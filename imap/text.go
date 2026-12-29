package main

import (
	"bytes"
	"encoding/base64"
	"io"
	"mime/quotedprintable"
	"regexp"
	"slices"
	"strings"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-message/charset"
	"golang.org/x/net/html"
)

func textPart(item *imapclient.FetchMessageBuffer, preferred string) (*imap.BodyStructureSinglePart, []int) {
	if item.BodyStructure == nil {
		return nil, nil
	}
	var part *imap.BodyStructureSinglePart
	var path []int
	item.BodyStructure.Walk(func(p []int, b imap.BodyStructure) bool {
		if d := b.Disposition(); d != nil && strings.EqualFold(d.Value, "attachment") {
			return false
		}
		single, ok := b.(*imap.BodyStructureSinglePart)
		if !ok {
			return true
		}
		kind := single.MediaType()
		if single.Filename() == "" && (kind == "text/plain" || kind == "text/html") && (part == nil || part.MediaType() != preferred && kind == preferred) {
			part, path = single, slices.Clone(p)
		}
		return false
	})
	return part, path
}

func transferReader(part *imap.BodyStructureSinglePart, rawData []byte) io.Reader {
	return decodedReader(part, bytes.NewReader(rawData))
}

func decodedReader(part *imap.BodyStructureSinglePart, r io.Reader) io.Reader {
	switch strings.ToLower(part.Encoding) {
	case "base64":
		r = base64.NewDecoder(base64.StdEncoding, r)
	case "quoted-printable":
		r = quotedprintable.NewReader(r)
	}
	return r
}

func decodeText(part *imap.BodyStructureSinglePart, rawData []byte) string {
	r := transferReader(part, rawData)
	if name := part.Params["charset"]; name != "" {
		if decoded, err := charset.Reader(name, r); err == nil {
			r = decoded
		}
	}
	// Truncated MIME parts can end inside an encoded character.
	raw, _ := io.ReadAll(io.LimitReader(r, 4<<20))
	return strings.TrimSpace(strings.ToValidUTF8(string(raw), ""))
}

// Some senders put a complete HTML document in a text/plain part.
// Don't reinterpret isolated tags or code snippets as a document.
var htmlDocument = regexp.MustCompile("(?i)^\\s*<(!doctype\\s+html|html)(\\s|>)")

func isHTML(part *imap.BodyStructureSinglePart, text string) bool {
	return part.MediaType() == "text/html" || htmlDocument.MatchString(strings.TrimPrefix(text, "\ufeff"))
}

func previewText(part *imap.BodyStructureSinglePart, rawData []byte) string {
	text := decodeText(part, rawData)
	if isHTML(part, text) {
		text = htmlText(text)
	}

	runes := []rune(strings.Join(strings.Fields(text), " "))
	return string(runes[:min(len(runes), 500)])
}

func htmlText(text string) string {
	z := html.NewTokenizer(strings.NewReader(text))
	var out strings.Builder
	skip := ""
	for {
		switch z.Next() {
		case html.ErrorToken:
			return out.String()
		case html.StartTagToken:
			name, _ := z.TagName()
			switch string(name) {
			case "style", "script", "head":
				if skip == "" {
					skip = string(name)
				}
			}
		case html.EndTagToken:
			name, _ := z.TagName()
			if skip == string(name) {
				skip = ""
			}
		case html.TextToken:
			if skip == "" {
				out.Write(z.Text())
				out.WriteByte(' ')
			}
		}
	}
}
