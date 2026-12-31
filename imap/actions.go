package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
)

func writeResult(err error, atomic bool) result {
	if err == nil {
		return result{"outcome": "confirmed"}
	}
	var status *imap.Error
	if atomic && errors.As(err, &status) && (status.Type == imap.StatusResponseTypeNo || status.Type == imap.StatusResponseTypeBad) {
		return result{"error": "write", "outcome": "rejected"}
	}
	return result{"error": "write", "outcome": "unknown"}
}

func (q request) writesMailbox() bool {
	return q.Op == "seen" || q.Op == "move" || q.Op == "markFolderRead"
}

func markFolderRead(c *imapclient.Client, box *imap.SelectData) result {
	if box.ReadOnly || box.UIDValidity == 0 {
		return result{"error": "readonly"}
	}
	var through imap.UID
	if box.NumMessages > 0 {
		// Freeze the range at SELECT. A wildcard would include later deliveries.
		if box.UIDNext > 1 {
			through = box.UIDNext - 1
		} else {
			last, err := c.Fetch(imap.SeqSetNum(box.NumMessages), &imap.FetchOptions{UID: true}).Collect()
			if err != nil || len(last) != 1 || last[0].UID == 0 {
				return result{"error": "expired"}
			}
			through = last[0].UID
		}
		var set imap.UIDSet
		set.AddRange(1, through)
		err := c.Store(set, &imap.StoreFlags{Op: imap.StoreFlagsAdd, Flags: []imap.Flag{imap.FlagSeen}, Silent: true}, nil).Close()
		if err != nil {
			return writeResult(err, false)
		}
	}
	return result{"outcome": "confirmed", "validity": box.UIDValidity, "through": through}
}

func changeMessage(c *imapclient.Client, q request) result {
	set := imap.UIDSetNum(q.UID)
	items, err := c.Fetch(set, &imap.FetchOptions{UID: true}).Collect()
	if err != nil {
		return result{"error": "network"}
	}
	if !slices.ContainsFunc(items, func(m *imapclient.FetchMessageBuffer) bool { return m.UID == q.UID }) {
		return result{"error": "expired"}
	}
	if q.Op == "seen" {
		op := imap.StoreFlagsAdd
		if q.Unread {
			op = imap.StoreFlagsDel
		}
		err := c.Store(set, &imap.StoreFlags{Op: op, Flags: []imap.Flag{imap.FlagSeen}, Silent: true}, nil).Close()
		return writeResult(err, true)
	}
	// The library pipelines deletion before COPY is confirmed, even with UIDPLUS.
	if !c.Caps().Has(imap.CapMove) {
		return result{"error": "unsupportedMove"}
	}
	if q.Destination == "" || q.Destination == q.Folder {
		return result{"error": "destination"}
	}
	if q.CreateArchive && q.Destination == "Archive" {
		if err := c.Create("Archive", nil).Wait(); err != nil {
			r := writeResult(err, true)
			r["error"] = "destination"
			return r
		}
	}
	_, err = c.Move(set, q.Destination).Wait()
	return writeResult(err, true)
}

type attachment struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	Size uint32 `json:"size"`
	path []int
	part *imap.BodyStructureSinglePart
}

func attachments(item *imapclient.FetchMessageBuffer) []attachment {
	out := []attachment{}
	if item.BodyStructure == nil {
		return out
	}
	item.BodyStructure.Walk(func(path []int, b imap.BodyStructure) bool {
		p, ok := b.(*imap.BodyStructureSinglePart)
		if !ok {
			return true
		}
		d := p.Disposition()
		isFile := d != nil && strings.EqualFold(d.Value, "attachment")
		name := p.Filename()
		if !isFile && (name == "" && (strings.HasPrefix(p.MediaType(), "text/") || p.ID != "") || p.ID != "" && imageType(p.MediaType())) {
			return false
		}
		name = strings.Map(func(r rune) rune {
			if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || strings.ContainsRune("/\\:", r) {
				return '_'
			}
			return r
		}, name)
		name = strings.Trim(name, " .")
		if name == "" {
			name = fmt.Sprintf("attachment-%d", len(out)+1)
		}
		out = append(out, attachment{name, p.MediaType(), p.Size, slices.Clone(path), p})
		return false
	})
	return out
}

func download(c *imapclient.Client, q request) result {
	if q.Validity == 0 || q.UID == 0 || q.Attachment < 0 {
		return result{"error": "file"}
	}
	remaining := attachmentLimit
	if q.Forward != nil {
		for _, path := range q.Files {
			info, err := os.Stat(path)
			if err != nil || !info.Mode().IsRegular() {
				return result{"error": "file"}
			}
			remaining -= info.Size()
			if remaining < 0 {
				return result{"error": "size"}
			}
		}
	}
	items, err := messageParts(c, q, false)
	if err != nil {
		return result{"error": "network"}
	}
	for _, item := range items {
		if item.UID != q.UID {
			continue
		}
		files := attachments(item)
		if q.Forward == nil {
			if q.Attachment >= len(files) {
				break
			}
			_, problem := saveAttachment(c, q.UID, files[q.Attachment], q.File, -1)
			if problem != "" {
				return result{"error": problem}
			}
			return result{}
		}
		if len(q.Forward) != len(files) {
			break
		}
		for i, path := range q.Forward {
			n, problem := saveAttachment(c, q.UID, files[i], path, remaining)
			if problem != "" {
				return result{"error": problem}
			}
			remaining -= n
		}
		return result{}
	}
	return result{"error": "expired"}
}

// A negative limit is for a normal download, outside the SMTP attachment budget.
func saveAttachment(c *imapclient.Client, uid imap.UID, a attachment, path string, limit int64) (int64, string) {
	if !filepath.IsAbs(path) {
		return 0, "file"
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".tiny-mail-*")
	if err != nil {
		return 0, "file"
	}
	defer os.Remove(f.Name())
	section := &imap.FetchItemBodySection{Peek: true, Part: a.path}
	cmd := c.Fetch(imap.UIDSetNum(uid), &imap.FetchOptions{BodySection: []*imap.FetchItemBodySection{section}})
	var written int64
	found := false
	for msg := cmd.Next(); msg != nil; msg = cmd.Next() {
		var got imap.UID
		copied := false
		for field := msg.Next(); field != nil; field = msg.Next() {
			switch data := field.(type) {
			case imapclient.FetchItemDataUID:
				got = data.UID
			case imapclient.FetchItemDataBodySection:
				if data.Literal == nil || !data.MatchCommand(section) || err != nil || copied || found {
					continue
				}
				reader := decodedReader(a.part, data.Literal)
				if limit >= 0 {
					reader = io.LimitReader(reader, limit+1)
				}
				written, err = io.Copy(f, reader)
				if limit >= 0 && written > limit {
					// FETCH.Close drains unread literals. Abort this connection first.
					go c.Close()
					cmd.Close()
					f.Close()
					return 0, "size"
				}
				copied = true
			}
		}
		if copied {
			found = got == uid
		}
	}
	fetchErr := cmd.Close()
	closeErr := f.Close()
	if fetchErr != nil || !found {
		return 0, "network"
	}
	if closeErr != nil || err != nil || os.Rename(f.Name(), path) != nil {
		return 0, "file"
	}
	return written, ""
}
