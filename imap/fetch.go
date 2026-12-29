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

func folders(c *imapclient.Client) result {
	options := &imap.ListOptions{ReturnSpecialUse: c.Caps().Has(imap.CapSpecialUse)}
	boxes, err := c.List("", "*", options).Collect()
	if err != nil && options.ReturnSpecialUse {
		boxes, err = c.List("", "*", nil).Collect()
	}
	if err != nil {
		return result{"error": "folders"}
	}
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
		list = append(list, result{"name": name, "sep": sep, "attrs": b.Attrs})
	}
	return result{"folders": list}
}

// Mail.ru may send ("boundary" NIL) in BODYSTRUCTURE. The IMAP decoder
// rejects this non-string value and closes the connection for the whole page.
// BODY omits the extension fields but keeps MIME types, encodings and paths.
func structure(q request) *imap.FetchItemBodyStructure {
	return &imap.FetchItemBodyStructure{Extended: provider(q.Address) != "mail.ru"}
}

// BODY omits Content-Disposition. Recover it from bounded MIME headers
// before choosing previews or attachments. Batch equal paths across UIDs.
func dispositions(c *imapclient.Client, items []*imapclient.FetchMessageBuffer, skip []imap.UID, previews bool) error {
	type group struct {
		section *imap.FetchItemBodySection
		parts   map[imap.UID]*imap.BodyStructureSinglePart
		ids     imap.UIDSet
	}
	groups := make(map[string]*group)
	for _, item := range items {
		if item.BodyStructure == nil || item.UID == 0 || slices.Contains(skip, item.UID) || slices.Contains(item.Flags, imap.FlagDeleted) {
			continue
		}
		item.BodyStructure.Walk(func(path []int, b imap.BodyStructure) bool {
			part, ok := b.(*imap.BodyStructureSinglePart)
			if !ok {
				return true
			}
			if previews && (part.Filename() != "" || (part.MediaType() != "text/plain" && part.MediaType() != "text/html")) {
				return false
			}
			key := fmt.Sprint(path)
			g := groups[key]
			if g == nil {
				g = &group{section: &imap.FetchItemBodySection{Peek: true, Part: slices.Clone(path), Specifier: imap.PartSpecifierMIME, Partial: &imap.SectionPartial{Size: 8192}}, parts: make(map[imap.UID]*imap.BodyStructureSinglePart)}
				groups[key] = g
			}
			g.ids.AddNum(item.UID)
			g.parts[item.UID] = part
			return false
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
			raw := row.FindBodySection(g.section)
			h, _ := textproto.NewReader(bufio.NewReader(bytes.NewReader(raw))).ReadMIMEHeader()
			value, params, err := mime.ParseMediaType(h.Get("Content-Disposition"))
			if err == nil {
				part.Extended = &imap.BodyStructureSinglePartExt{Disposition: &imap.BodyStructureDisposition{Value: value, Params: params}}
			}
		}
	}
	return nil
}

func messageParts(c *imapclient.Client, q request, envelope bool) ([]*imapclient.FetchMessageBuffer, error) {
	options := &imap.FetchOptions{Envelope: envelope, BodyStructure: structure(q)}
	items, err := c.Fetch(imap.UIDSetNum(q.UID), options).Collect()
	if err == nil && !options.BodyStructure.Extended {
		err = dispositions(c, items, nil, false)
	}
	return items, err
}

func execute(c *imapclient.Client, q request) result {
	if q.Op == "login" || q.Op == "folders" {
		return folders(c)
	}
	write := q.Op == "seen" || q.Op == "move"
	box, err := c.Select(q.Folder, &imap.SelectOptions{ReadOnly: !write}).Wait()
	if err != nil {
		return result{"error": "inbox"}
	}
	if q.Validity != 0 && q.Validity != box.UIDValidity && (q.UID != 0 || q.Before != 0) {
		return result{"error": "expired"}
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
	if q.Query == "" {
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
		if err := dispositions(c, items, known, true); err != nil {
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
		if q.Query != "" || (q.Validity == box.UIDValidity && slices.Contains(q.Known, item.UID)) {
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
