package main

import (
	"encoding/base64"
	"io"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"golang.org/x/net/html"
)

// Keep message rendering separate from the small, plain-text list previews.
func readMessage(c *imapclient.Client, q request) result {
	uid := q.UID
	set := imap.UIDSetNum(uid)
	items, err := messageParts(c, q, !q.TextOnly)
	if err == errUnverifiedPart {
		return result{"error": "format"}
	}
	if err != nil {
		return result{"error": "network"}
	}
	for _, item := range items {
		if item.UID != uid {
			continue
		}
		data := result{"text": "", "attachments": []attachment{}}
		if !q.TextOnly {
			data["attachments"] = attachments(item)
		}
		if e := item.Envelope; e != nil {
			data["messageID"] = e.MessageID
			if len(e.ReplyTo) > 0 {
				data["replyTo"] = e.ReplyTo[0].Addr()
			}
		}
		preferred := "text/html"
		if q.TextOnly {
			preferred = "text/plain"
		}
		part, path := textPart(item, preferred)
		if part == nil {
			return data
		}
		section := &imap.FetchItemBodySection{Peek: true, Part: path, Partial: &imap.SectionPartial{Size: 4 << 20}}
		fetched, err := c.Fetch(set, &imap.FetchOptions{BodySection: []*imap.FetchItemBodySection{section}}).Collect()
		if err != nil {
			return result{"error": "network"}
		}
		for _, body := range fetched {
			if body.UID != uid || len(body.BodySection) == 0 {
				continue
			}
			text := decodeText(part, body.BodySection[0].Bytes)
			data["text"] = text
			data["truncated"] = part.Size > 4<<20
			if text == "" || !isHTML(part, text) {
				return data
			}
			if q.TextOnly {
				data["text"] = strings.TrimSpace(htmlText(text))
				return data
			}
			doc, err := html.Parse(strings.NewReader(text))
			if err != nil {
				data["text"] = htmlText(text)
				return data
			}
			refs := make(map[string][]*html.Attribute)
			var links []string
			remote := clean(doc, refs, &links)
			if len(links) > maxLinks {
				data["linksLimited"] = true
				links = links[:maxLinks]
			}
			data["links"] = links
			if len(refs) > 0 {
				inlineImages(c, item, refs)
			}
			var markup strings.Builder
			if err := html.Render(&markup, doc); err != nil {
				data["text"] = htmlText(text)
				return data
			}
			data["html"] = markup.String()
			data["text"] = strings.TrimSpace(htmlText(markup.String()))
			data["remote"] = remote
			return data
		}
	}
	return result{"error": "expired"}
}

func webURL(value string) bool {
	u, err := url.Parse(value)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil
}

func imageType(kind string) bool {
	switch kind {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp":
		return true
	}
	return false
}

// Only passive mail markup reaches the sandbox. Never honor sender-supplied
// meta refresh, base URLs, form controls, frames or executable elements.
const maxLinks = 100

func clean(parent *html.Node, refs map[string][]*html.Attribute, links *[]string) bool {
	remote := false
	for n := parent.FirstChild; n != nil; {
		next := n.NextSibling
		switch n.Type {
		case html.TextNode:
		case html.ElementNode:
			switch n.Data {
			case "script", "noscript", "object", "embed", "iframe", "frame", "frameset", "meta", "base", "link", "svg", "math", "template", "input", "button", "textarea", "select", "video", "audio", "source", "canvas", "applet", "title", "portal", "fencedframe":
				parent.RemoveChild(n)
				n = next
				continue
			case "html", "head", "body", "style", "p", "div", "article", "section", "main", "header", "footer", "address", "aside", "center", "blockquote", "pre", "code", "samp", "kbd", "hr", "br", "wbr", "h1", "h2", "h3", "h4", "h5", "h6", "span", "font", "small", "big", "strong", "em", "sub", "sup", "b", "u", "i", "s", "a", "del", "ins", "mark", "strike", "abbr", "img", "picture", "figure", "figcaption", "ul", "ol", "li", "dl", "dt", "dd", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "col", "colgroup", "bdi", "bdo", "time":
			default:
				n.Data = "div"
				n.DataAtom = 0
			}
			attrs := n.Attr[:0]
			for _, a := range n.Attr {
				if a.Namespace != "" {
					continue
				}
				switch a.Key {
				case "class", "id", "lang", "dir", "style", "align", "valign", "height", "width", "color", "bgcolor", "border", "cellpadding", "cellspacing", "rowspan", "colspan", "span", "nowrap", "face", "size", "alt", "title", "role", "aria-label", "hidden", "start", "type", "media":
					if strings.Contains(strings.ToLower(a.Val), "url(") {
						remote = true
					}
				case "href":
					// Only a local index reaches the sandbox. The host confirms the actual URL.
					a.Val = strings.TrimSpace(a.Val)
					if strings.HasPrefix(a.Val, "//") {
						a.Val = "https:" + a.Val
					}
					if n.Data != "a" || !webURL(a.Val) {
						continue
					}
					if len(*links) >= maxLinks {
						if len(*links) == maxLinks {
							*links = append(*links, "") // truncation marker
						}
						continue
					}
					*links = append(*links, a.Val)
					a.Val = "tinymail-link:" + strconv.Itoa(len(*links)-1)
				case "src", "background":
					if a.Key == "src" && n.Data != "img" {
						continue
					}
					a.Val = strings.TrimSpace(a.Val)
					if strings.HasPrefix(a.Val, "//") {
						a.Val = "https:" + a.Val
					}
					low := strings.ToLower(a.Val)
					switch {
					case strings.HasPrefix(low, "cid:"):
					case strings.HasPrefix(low, "data:image/"):
						kind, _, _ := strings.Cut(low[5:], ";")
						if !imageType(kind) {
							continue
						}
					case webURL(a.Val):
						remote = true
					default:
						continue
					}
				default:
					continue
				}
				attrs = append(attrs, a)
			}
			n.Attr = attrs
			for i := range n.Attr {
				a := &n.Attr[i]
				if (a.Key == "src" || a.Key == "background") && strings.HasPrefix(strings.ToLower(a.Val), "cid:") {
					id, err := url.PathUnescape(a.Val[4:])
					a.Val = ""
					if err == nil && id != "" {
						refs[id] = append(refs[id], a)
					}
				}
			}
			if n.Data == "style" && n.FirstChild != nil && strings.Contains(strings.ToLower(n.FirstChild.Data), "url(") {
				remote = true
			}
			if clean(n, refs, links) {
				remote = true
			}
		default:
			parent.RemoveChild(n)
		}
		n = next
	}
	return remote
}

// Only reference-matched inline raster images are fetched, never arbitrary attachments.
func inlineImages(c *imapclient.Client, item *imapclient.FetchMessageBuffer, refs map[string][]*html.Attribute) {
	const maxBytes = 2 << 20
	remaining := uint32(maxBytes)
	var sections []*imap.FetchItemBodySection
	parts := map[*imap.FetchItemBodySection]*imap.BodyStructureSinglePart{}
	item.BodyStructure.Walk(func(path []int, b imap.BodyStructure) bool {
		if d := b.Disposition(); d != nil && strings.EqualFold(d.Value, "attachment") {
			return false
		}
		p, ok := b.(*imap.BodyStructureSinglePart)
		if !ok {
			return true
		}
		if !imageType(p.MediaType()) || len(refs[strings.Trim(p.ID, "<>")]) == 0 || p.Size == 0 || p.Size > remaining || len(sections) >= 20 {
			return false
		}
		remaining -= p.Size
		s := &imap.FetchItemBodySection{Peek: true, Part: slices.Clone(path)}
		sections = append(sections, s)
		parts[s] = p
		return false
	})
	if len(sections) == 0 {
		return
	}
	messages, err := c.Fetch(imap.UIDSetNum(item.UID), &imap.FetchOptions{BodySection: sections}).Collect()
	if err != nil {
		return
	}
	for _, m := range messages {
		if m.UID != item.UID {
			continue
		}
		budget := maxBytes
		for _, s := range sections {
			p := parts[s]
			raw, err := io.ReadAll(io.LimitReader(transferReader(p, m.FindBodySection(s)), int64(budget)+1))
			if err != nil || len(raw) == 0 || len(raw) > budget {
				continue
			}
			data := "data:" + p.MediaType() + ";base64," + base64.StdEncoding.EncodeToString(raw)
			for _, a := range refs[strings.Trim(p.ID, "<>")] {
				if len(raw) > budget {
					break
				}
				budget -= len(raw)
				a.Val = data
			}
		}
	}
}
