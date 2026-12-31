package main

import (
	"bufio"
	"bytes"
	"fmt"
	"mime"
	"net/textproto"
	"slices"
	"strings"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
)

type message struct {
	UID     imap.UID `json:"uid"`
	Subject string   `json:"subject"`
	Sender  string   `json:"sender"`
	Address string   `json:"address"`
	Date    int64    `json:"date"`
	Unread  bool     `json:"unread"`
	Flagged bool     `json:"flagged"`
	Preview string   `json:"preview"`
}

// Ask for counters with LIST where available. Older servers can pipeline
// STATUS without selecting folders or downloading messages.
var folderStatus = imap.StatusOptions{NumUnseen: true, NumMessages: true}

func loadCounts(c *imapclient.Client, boxes []*imap.ListData) {
	type pending struct {
		box *imap.ListData
		cmd *imapclient.StatusCommand
	}
	for batch := range slices.Chunk(boxes, 12) {
		var requests []pending
		for _, b := range batch {
			if b.Status != nil || slices.Contains(b.Attrs, imap.MailboxAttrNoSelect) || slices.Contains(b.Attrs, imap.MailboxAttrNonExistent) {
				continue
			}
			requests = append(requests, pending{b, c.Status(b.Mailbox, &folderStatus)})
		}
		for _, r := range requests {
			if status, err := r.cmd.Wait(); err == nil {
				r.box.Status = status
			}
		}
	}
}

func folderCounts(b *imap.ListData) result {
	row := result{"name": b.Mailbox}
	if s := b.Status; s != nil {
		if s.NumUnseen != nil {
			row["unseen"] = *s.NumUnseen
		}
		if s.NumMessages != nil {
			row["total"] = *s.NumMessages
		}
	}
	return row
}

// The Flagged favorite searches INBOX, not every provider label.
func countFlagged(c *imapclient.Client) (uint32, error) {
	countOnly := c.Caps().Has(imap.CapESearch)
	matches, err := c.Search(&imap.SearchCriteria{Flag: []imap.Flag{imap.FlagFlagged}}, &imap.SearchOptions{ReturnCount: countOnly}).Wait()
	if err != nil {
		return 0, err
	}
	if countOnly {
		return matches.Count, nil
	}
	ranges, _ := matches.All.(imap.SeqSet)
	var n uint32
	for _, r := range ranges {
		n += r.Stop - r.Start + 1
	}
	return n, nil
}

func changedCounts(c *imapclient.Client, q request) []result {
	firstPage := q.Op == "page" && q.Before == 0 && q.Query == "" && !q.HeadersOnly
	if !firstPage && !q.writesMailbox() {
		return nil
	}
	boxes := []*imap.ListData{{Mailbox: q.Folder}}
	if q.Op == "move" && q.Destination != q.Folder {
		boxes = append(boxes, &imap.ListData{Mailbox: q.Destination})
	}
	loadCounts(c, boxes)
	var rows []result
	for _, b := range boxes {
		row := folderCounts(b)
		if b.Mailbox == "INBOX" && (firstPage || q.Op == "move") {
			if count, err := countFlagged(c); err == nil {
				row["flagged"] = count
			}
		}
		if len(row) > 1 {
			rows = append(rows, row)
		}
	}
	return rows
}

func folders(c *imapclient.Client) result {
	options := &imap.ListOptions{ReturnSpecialUse: c.Caps().Has(imap.CapSpecialUse)}
	if c.Caps().Has(imap.CapListStatus) {
		options.ReturnStatus = &folderStatus
	}
	boxes, err := c.List("", "*", options).Collect()
	if err != nil && options.ReturnStatus != nil {
		options.ReturnStatus = nil
		boxes, err = c.List("", "*", options).Collect()
	}
	if err != nil && options.ReturnSpecialUse {
		boxes, err = c.List("", "*", nil).Collect()
	}
	if err != nil {
		return result{"error": "folders"}
	}
	loadCounts(c, boxes)
	list := []result{}
	for _, b := range boxes {
		sep := ""
		if b.Delim != 0 {
			sep = string(b.Delim)
		}
		name := b.Mailbox
		if strings.EqualFold(name, "INBOX") {
			name = "INBOX"
		}
		row := folderCounts(b)
		row["name"], row["sep"], row["attrs"] = name, sep, b.Attrs
		list = append(list, row)
	}
	return result{"folders": list}
}

// Mail.ru may send ("boundary" NIL) in BODYSTRUCTURE. The IMAP decoder
// rejects this non-string value and closes the connection for the whole page.
// BODY omits the extension fields but keeps MIME types, encodings and paths.
func structure(q request) *imap.FetchItemBodyStructure {
	return &imap.FetchItemBodyStructure{Extended: provider(q.Address) != "mail.ru"}
}

var errUnverifiedPart = fmt.Errorf("incomplete MIME part metadata")

const mimeHeaderLimit = 8192

// A missing/truncated section cannot establish that the part is a body.
// An absent Content-Disposition is valid only after the complete header.
func parseDisposition(raw []byte) (*imap.BodyStructureDisposition, bool) {
	h, err := textproto.NewReader(bufio.NewReader(bytes.NewReader(raw))).ReadMIMEHeader()
	complete := err == nil && len(raw) < mimeHeaderLimit
	fields := h.Values("Content-Disposition")
	if len(fields) == 0 {
		return nil, complete
	}
	// Keep an explicit file classification for ordinary previews and downloads
	// even if a later header was cut off. MCP still requires a complete section.
	value, params, err := mime.ParseMediaType(fields[0])
	if err != nil {
		return nil, false
	}
	d := &imap.BodyStructureDisposition{Value: value, Params: params}
	return d, complete && len(fields) == 1 && (value == "attachment" || value == "inline")
}

// BODY omits Content-Disposition. Recover it from bounded MIME headers
// before choosing previews or attachments. Batch equal paths across UIDs.
func dispositions(c *imapclient.Client, items []*imapclient.FetchMessageBuffer, skip []imap.UID, previews, strict bool) error {
	type group struct {
		section *imap.FetchItemBodySection
		parts   map[imap.UID]imap.BodyStructure
		ids     imap.UIDSet
	}
	groups := make(map[string]*group)
	for _, item := range items {
		if item.BodyStructure == nil || item.UID == 0 || slices.Contains(skip, item.UID) || slices.Contains(item.Flags, imap.FlagDeleted) {
			continue
		}
		item.BodyStructure.Walk(func(path []int, b imap.BodyStructure) bool {
			part, ok := b.(*imap.BodyStructureSinglePart)
			if !ok && (!strict || len(path) == 0) {
				return true
			}
			if ok && (previews || strict) && (part.Filename() != "" || (part.MediaType() != "text/plain" && part.MediaType() != "text/html")) {
				return false
			}
			key := fmt.Sprint(path)
			g := groups[key]
			if g == nil {
				g = &group{section: &imap.FetchItemBodySection{Peek: true, Part: slices.Clone(path), Specifier: imap.PartSpecifierMIME, Partial: &imap.SectionPartial{Size: mimeHeaderLimit}}, parts: make(map[imap.UID]imap.BodyStructure)}
				groups[key] = g
			}
			g.ids.AddNum(item.UID)
			g.parts[item.UID] = b
			return !ok
		})
	}
	for _, g := range groups {
		rows, err := c.Fetch(g.ids, &imap.FetchOptions{BodySection: []*imap.FetchItemBodySection{g.section}}).Collect()
		if err != nil {
			return err
		}
		for _, row := range rows {
			part := g.parts[row.UID]
			if part == nil {
				continue
			}
			disposition, complete := parseDisposition(row.FindBodySection(g.section))
			if complete {
				delete(g.parts, row.UID)
			}
			if disposition == nil {
				continue
			}
			switch p := part.(type) {
			case *imap.BodyStructureSinglePart:
				p.Extended = &imap.BodyStructureSinglePartExt{Disposition: disposition}
			case *imap.BodyStructureMultiPart:
				p.Extended = &imap.BodyStructureMultiPartExt{Disposition: disposition}
			}
		}
		if strict && len(g.parts) > 0 {
			return errUnverifiedPart
		}
	}
	return nil
}

func messageParts(c *imapclient.Client, q request, envelope bool) ([]*imapclient.FetchMessageBuffer, error) {
	options := &imap.FetchOptions{Envelope: envelope, BodyStructure: structure(q)}
	items, err := c.Fetch(imap.UIDSetNum(q.UID), options).Collect()
	if err == nil && !options.BodyStructure.Extended {
		err = dispositions(c, items, nil, false, q.TextOnly)
	}
	return items, err
}

func execute(c *imapclient.Client, q request) result {
	if q.Op == "login" || q.Op == "folders" {
		return folders(c)
	}
	write := q.writesMailbox()
	box, err := c.Select(q.Folder, &imap.SelectOptions{ReadOnly: !write}).Wait()
	if err != nil {
		return result{"error": "inbox"}
	}
	if q.Validity != 0 && q.Validity != box.UIDValidity && (q.UID != 0 || q.Before != 0) {
		return result{"error": "expired"}
	}
	if q.Op == "markFolderRead" {
		return markFolderRead(c, box)
	}
	if write {
		if box.ReadOnly || q.Validity == 0 || q.UID == 0 {
			return result{"error": "readonly"}
		}
		return changeMessage(c, q)
	}
	if q.Op == "attachment" {
		return download(c, q)
	}
	data := result{"validity": box.UIDValidity, "total": box.NumMessages}
	if q.UID != 0 {
		return readMessage(c, q)
	}
	set, more, err := pageSet(c, q, box.NumMessages)
	if err != nil {
		return result{"error": "search"}
	}
	rows := []message{}
	data["messages"] = rows
	if set == nil {
		return data
	}
	// SEARCH TEXT runs on the server. A broad search must not fetch
	// MIME structures or preview bytes for every hit in every folder.
	options := &imap.FetchOptions{UID: true, Flags: true, Envelope: true, InternalDate: true}
	if !q.HeadersOnly && q.Query == "" {
		options.BodyStructure = structure(q)
	}
	items, err := c.Fetch(set, options).Collect()
	if err != nil {
		return result{"error": "network"}
	}
	if options.BodyStructure != nil && !options.BodyStructure.Extended {
		var known []imap.UID
		if q.Validity == box.UIDValidity {
			known = q.Known
		}
		if err := dispositions(c, items, known, true, false); err != nil {
			return result{"error": "network"}
		}
	}
	groups := map[string][]imap.UID{}
	paths := map[string][]int{}
	parts := map[imap.UID]*imap.BodyStructureSinglePart{}
	indices := map[imap.UID]int{}
	var oldest imap.UID
	for _, item := range items {
		if item.UID == 0 || item.Envelope == nil {
			continue
		}
		if oldest == 0 || item.UID < oldest {
			oldest = item.UID
		}
		if slices.Contains(item.Flags, imap.FlagDeleted) {
			continue
		}
		m := message{UID: item.UID, Subject: item.Envelope.Subject, Date: item.InternalDate.UnixMilli(),
			Unread: !slices.Contains(item.Flags, imap.FlagSeen), Flagged: slices.Contains(item.Flags, imap.FlagFlagged)}
		if len(item.Envelope.From) > 0 {
			from := item.Envelope.From[0]
			m.Sender, m.Address = from.Name, from.Addr()
		}
		if m.Sender == "" {
			m.Sender = m.Address
		}
		indices[m.UID] = len(rows)
		rows = append(rows, m)
		if q.HeadersOnly || q.Query != "" || (q.Validity == box.UIDValidity && slices.Contains(q.Known, item.UID)) {
			continue
		}
		if part, path := textPart(item, "text/plain"); part != nil {
			key := fmt.Sprint(path)
			parts[item.UID] = part
			groups[key] = append(groups[key], item.UID)
			paths[key] = path
		}
	}
	// Fetch previews in batches grouped by MIME section; never fetch attachments.
	for key, uids := range groups {
		sec := &imap.FetchItemBodySection{Part: paths[key], Peek: true, Partial: &imap.SectionPartial{Size: 4096}}
		buffers, err := c.Fetch(imap.UIDSetNum(uids...), &imap.FetchOptions{BodySection: []*imap.FetchItemBodySection{sec}}).Collect()
		if err != nil {
			return result{"error": "network"}
		}
		for _, b := range buffers {
			if part := parts[b.UID]; part != nil && len(b.BodySection) > 0 {
				rows[indices[b.UID]].Preview = previewText(part, b.BodySection[0].Bytes)
			}
		}
	}
	data["messages"] = rows
	if more && oldest > 1 {
		data["next"] = oldest
	}
	return data
}

func pageSet(c *imapclient.Client, q request, count uint32) (imap.NumSet, bool, error) {
	if count == 0 || q.Before == 1 {
		return nil, false, nil
	}
	if q.Filter == "" && q.Query == "" {
		// Resolve the stable UID cursor again after new arrivals or expunges.
		end := count
		if q.Before != 0 {
			items, err := c.Fetch(imap.UIDSetNum(q.Before), &imap.FetchOptions{UID: true}).Collect()
			if err != nil {
				return nil, false, err
			}
			end = 0
			for _, m := range items {
				if m.UID == q.Before {
					end = m.SeqNum - 1
				}
			}
			if end == 0 && len(items) > 0 {
				return nil, false, nil
			}
		}
		if end > 0 {
			var set imap.SeqSet
			set.AddRange(uint32(max(1, int(end)-q.Limit+1)), end)
			return set, int(end) > q.Limit, nil
		}
	}
	criteria := &imap.SearchCriteria{NotFlag: []imap.Flag{imap.FlagDeleted}}
	if q.Filter == "unread" {
		criteria.NotFlag = append(criteria.NotFlag, imap.FlagSeen)
	}
	if q.Filter == "flagged" {
		criteria.Flag = []imap.Flag{imap.FlagFlagged}
	}
	if q.Query != "" {
		criteria.Text = []string{q.Query}
	}
	if q.Before > 1 {
		criteria.UID = []imap.UIDSet{{{Start: 1, Stop: q.Before - 1}}}
	}
	matches, err := c.UIDSearch(criteria, nil).Wait()
	if err != nil {
		return nil, false, err
	}
	// Walk compact UID ranges backwards without materializing every matching ID.
	ranges, _ := matches.All.(imap.UIDSet)
	var page imap.UIDSet
	n := 0
	for i := len(ranges) - 1; i >= 0; i-- {
		r := ranges[i]
		for id := r.Stop; id >= r.Start && id != 0; id-- {
			if n == q.Limit {
				return page, true, nil
			}
			page.AddNum(id)
			n++
		}
	}
	if n == 0 {
		return nil, false, nil
	}
	return page, false, nil
}
