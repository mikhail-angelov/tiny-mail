package main

import (
	"errors"
	"flag"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"
	"golang.org/x/net/html"
)

func localClient(t *testing.T) (*imapclient.Client, *imapmemserver.User) {
	t.Helper()
	mem := imapmemserver.New()
	user := imapmemserver.NewUser("test", "local")
	mem.AddUser(user)
	if err := user.Create("INBOX", nil); err != nil {
		t.Fatal(err)
	}
	listener := local(t)
	srv := imapserver.New(&imapserver.Options{
		InsecureAuth: true, Caps: imap.CapSet{imap.CapIMAP4rev1: {}, imap.CapMove: {}, imap.CapUIDPlus: {}},
		NewSession: func(*imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return mem.NewSession(), nil, nil
		},
	})
	go srv.Serve(listener)
	t.Cleanup(func() { srv.Close() })
	c, err := imapclient.DialInsecure(listener.Addr().String(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c, user
}

func mailbox(t *testing.T) (*imapclient.Client, *imapmemserver.User) {
	t.Helper()
	c, user := localClient(t)
	if err := c.Login("test", "local").Wait(); err != nil {
		t.Fatal(err)
	}
	return c, user
}

func deliver(t *testing.T, user *imapmemserver.User, raw string, flags ...imap.Flag) request {
	t.Helper()
	data, err := user.Append("INBOX", strings.NewReader(strings.ReplaceAll(raw, "\n", "\r\n")), &imap.AppendOptions{Flags: flags})
	if err != nil {
		t.Fatal(err)
	}
	return request{Op: "read", Folder: "INBOX", Validity: data.UIDValidity, UID: data.UID}
}

func expectError(t *testing.T, r result, want string) {
	t.Helper()
	got, _ := r["error"].(string)
	if got != want {
		t.Fatalf("error %q, want %q", got, want)
	}
}

const mixedMail = `From: Local <local@example.invalid>
Reply-To: reply@example.invalid
Message-ID: <test@example.invalid>
Subject: Mixed
MIME-Version: 1.0
Content-Type: multipart/related; boundary=mix

--mix
Content-Type: text/html; charset=utf-8

<head><style>body{color:red}</style></head>
<p>Hello <a href="https://example.invalid/a">link</a></p>
<script>hidden()</script><img src="cid:test"><img src="//example.invalid/track">
--mix
Content-Type: image/png
Content-ID: <test>
Content-Disposition: inline

placeholder
--mix
Content-Type: text/plain
Content-Disposition: attachment; filename="note.txt"

first
--mix
Content-Type: application/octet-stream
Content-Disposition: attachment

second
--mix--
`

func TestReadHTMLAndInlineParts(t *testing.T) {
	for _, address := range []string{"test@ya.ru", "test@bk.ru"} {
		t.Run(address, func(t *testing.T) {
			c, user := mailbox(t)
			q := deliver(t, user, mixedMail)
			q.Address = address
			r := execute(c, q)
			expectError(t, r, "")
			if r["remote"] != true || r["replyTo"] != "reply@example.invalid" || r["messageID"] != "test@example.invalid" {
				t.Fatal("missing message metadata")
			}
			markup := r["html"].(string)
			for _, want := range []string{"tinymail-link:0", "data:image/png;base64,", "https://example.invalid/track"} {
				if !strings.Contains(markup, want) {
					t.Fatalf("missing HTML feature %q", want)
				}
			}
			if strings.Contains(markup, "script") || strings.Contains(markup, "cid:test") || !slices.Equal(r["links"].([]string), []string{"https://example.invalid/a"}) {
				t.Fatal("unsafe HTML or link mapping")
			}
			if got := strings.TrimSpace(r["text"].(string)); got != "Hello  link" && got != "Hello link" {
				t.Fatalf("plain text projection: %q", got)
			}
			if files := r["attachments"].([]attachment); len(files) != 2 || files[0].Name != "note.txt" || files[1].Name != "attachment-2" {
				t.Fatal("wrong MIME attachment list")
			}
			page := execute(c, request{Op: "page", Address: address, Folder: "INBOX", Limit: 50})
			rows := page["messages"].([]message)
			if len(rows) != 1 || !rows[0].Unread || rows[0].Preview != "Hello link" {
				t.Fatal("preview leaked markup or set Seen")
			}
			q.UID++
			expectError(t, execute(c, q), "expired")
			plain := deliver(t, user, "Content-Type: text/plain\nContent-Transfer-Encoding: quoted-printable\n\ntest=20message")
			if execute(c, plain)["text"] != "test message" {
				t.Fatal("plain body decode")
			}
			binary := deliver(t, user, "Content-Type: application/octet-stream\nContent-Disposition: attachment\n\ncontent")
			if execute(c, binary)["text"] != "" {
				t.Fatal("attachment must not be used as text")
			}
		})
	}
}

func TestMailLinkDestinations(t *testing.T) {
	doc, err := html.Parse(strings.NewReader(`<a href=" //example.invalid/a?x=1&amp;y=2 ">ok</a>
        <a href="https://example.invalid/#read">next</a>
        <a href="javascript:alert(1)">script</a>
        <a href="https://user@example.invalid">credentials</a>
        <a href="tinymail-link:1">forged</a>`))
	if err != nil {
		t.Fatal(err)
	}
	var links []string
	clean(doc, map[string][]*html.Attribute{}, &links)
	if !slices.Equal(links, []string{"https://example.invalid/a?x=1&y=2", "https://example.invalid/#read"}) {
		t.Fatal("unexpected destinations")
	}
	var markup strings.Builder
	if err := html.Render(&markup, doc); err != nil {
		t.Fatal(err)
	}
	if strings.Count(markup.String(), "href=") != 2 || strings.Contains(markup.String(), "example.invalid") {
		t.Fatal("unsafe link markup")
	}
}

func TestMarkupAllowlist(t *testing.T) {
	doc, err := html.Parse(strings.NewReader(`<!-- private --><style>p{background:url(x)}</style>
 <form><p style="background:url(y)" id="kept" src="bad"><a href="file:///tmp">no</a>
 <img src="data:image/svg+xml;foo"><img src="data:image/png;foo">
 <img src="cid:local%40id"><img src="cid:%zz"><img src="file:///bad"></p></form>`))
	if err != nil {
		t.Fatal(err)
	}
	refs := map[string][]*html.Attribute{}
	var links []string
	if !clean(doc, refs, &links) || len(refs["local@id"]) != 1 || len(links) != 0 {
		t.Fatal("URL filtering")
	}
	var out strings.Builder
	if err := html.Render(&out, doc); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"file:", "svg+xml", "<form", "private", "src=\"bad\""} {
		if strings.Contains(out.String(), bad) {
			t.Fatalf("kept %q", bad)
		}
	}
	if !strings.Contains(out.String(), "data:image/png;") {
		t.Fatal("safe image stripped")
	}
	if textPart, _ := textPart(&imapclient.FetchMessageBuffer{}, "text/plain"); textPart != nil {
		t.Fatal("absent MIME tree")
	}
	if len(attachments(&imapclient.FetchMessageBuffer{})) != 0 {
		t.Fatal("unexpected file")
	}
}

func TestDownloadAndForward(t *testing.T) {
	c, user := mailbox(t)
	q := deliver(t, user, mixedMail)
	dir := t.TempDir()
	q.Op = "attachment"
	q.File = filepath.Join(dir, "one")
	expectError(t, execute(c, q), "")
	q.File = "relative"
	expectError(t, execute(c, q), "file")
	q.Attachment = 2
	expectError(t, execute(c, q), "expired")
	q.Forward = []string{filepath.Join(dir, "a")}
	expectError(t, execute(c, q), "expired")
	q.Forward = append(q.Forward, filepath.Join(dir, "b"))
	q.Files = []string{dir}
	expectError(t, execute(c, q), "file")
	q.Files = []string{filepath.Join(dir, "one")}
	expectError(t, execute(c, q), "")
	for i, name := range q.Forward {
		content, err := os.ReadFile(name)
		if err != nil || strings.TrimSpace(string(content)) != []string{"first", "second"}[i] {
			t.Fatalf("wrong forwarded file %d", i)
		}
	}
	q.Forward[0] = filepath.Join(dir, "missing", "test")
	expectError(t, execute(c, q), "file")
	if err := os.Truncate(q.Files[0], attachmentLimit+1); err != nil {
		t.Fatal(err)
	}
	expectError(t, execute(c, q), "size")
	q.Validity = 0
	expectError(t, download(c, q), "file")
}

func TestSearchCursorsAndFlags(t *testing.T) {
	c, user := mailbox(t)
	q := request{Op: "page", Folder: "INBOX", Limit: 2}
	check := func(want ...imap.UID) result {
		t.Helper()
		r := execute(c, q)
		expectError(t, r, "")
		var ids []imap.UID
		for _, row := range r["messages"].([]message) {
			ids = append(ids, row.UID)
		}
		slices.Sort(ids)
		if !slices.Equal(ids, want) {
			t.Fatalf("filter=%s query=%s before=%d got %v want %v", q.Filter, q.Query, q.Before, ids, want)
		}
		return r
	}
	check()
	const mail = "Subject: example\nContent-Type: text/plain\n\nmatch"
	first := deliver(t, user, mail, imap.FlagFlagged)
	second := deliver(t, user, mail, imap.FlagSeen)
	third := deliver(t, user, mail)
	fourth := deliver(t, user, "Subject: test\n\nother", imap.FlagFlagged)
	q.Validity = first.Validity
	r := check(third.UID, fourth.UID)
	q.Before = r["next"].(imap.UID)
	check(first.UID, second.UID)
	q.Before = first.UID
	check()
	q.Before = 0
	q.Known = []imap.UID{third.UID}
	for _, m := range check(third.UID, fourth.UID)["messages"].([]message) {
		if m.UID == third.UID && m.Preview != "" {
			t.Fatal("known preview was refetched")
		}
	}
	q.Query = "match"
	r = check(second.UID, third.UID)
	q.Before = r["next"].(imap.UID)
	check(first.UID)
	q.Before = 0
	q.Query = "absent"
	check()
	q.Query = ""
	q.Filter = "flagged"
	check(first.UID, fourth.UID)
	q.Filter = "unread"
	check(third.UID, fourth.UID)
	second.Op = "seen"
	second.Unread = true
	if execute(c, second)["outcome"] != "confirmed" {
		t.Fatal("unread failed")
	}
	q.Limit = 10
	check(first.UID, second.UID, third.UID, fourth.UID)
	second.Validity++
	expectError(t, execute(c, second), "expired")
	second.Validity = 0
	expectError(t, execute(c, second), "readonly")
	first.Op = "move"
	first.Destination = "INBOX"
	expectError(t, execute(c, first), "destination")
	first.UID = 100
	expectError(t, execute(c, first), "expired")
	q.Folder = "missing"
	expectError(t, execute(c, q), "inbox")
}

func TestProtocolCommands(t *testing.T) {
	const base = `{"address":"local","serial":1,"folder":"INBOX",`
	for _, body := range []string{
		`"op":"login","password":"test"`, `"op":"submit","password":"test","to":"local"`,
		`"op":"page","limit":5,"known":[4],"validity":2`,
		`"op":"read","uid":3,"validity":2`, `"op":"seen","uid":3,"validity":2,"unread":false`,
		`"op":"move","uid":3,"validity":2,"destination":"Work"`,
		`"op":"attachment","uid":3,"validity":2,"file":"local","attachment":0`,
	} {
		if _, ok := decode([]byte(base + body + "}")); !ok {
			t.Errorf("valid command rejected: %s", body)
		}
	}
	for _, line := range []string{"{}", base + `"op":"page","limit":1,"known":[0],"validity":2}`, base + `"op":"page","limit":1,"before":4}`, base + `"op":"seen","uid":3,"validity":2}`} {
		if _, ok := decode([]byte(line)); ok {
			t.Error("accepted invalid command")
		}
	}
}

func TestOutlookAuthentication(t *testing.T) {
	auth := xoauth2{"test@outlook.com", "example"}
	mechanism, initial, err := auth.Start()
	if err != nil || mechanism != "XOAUTH2" || string(initial) != "user=test@outlook.com\x01auth=Bearer example\x01\x01" {
		t.Fatal("wrong XOAUTH2 format")
	}
	if response, err := auth.Next(nil); err != nil || len(response) != 0 {
		t.Fatal("unexpected challenge response")
	}
	q := request{Address: auth.address, Password: auth.token, To: "to@example.invalid", Body: "text"}
	done := make(chan struct{})
	expectError(t, submitWith(q, func(host string) (net.Conn, error) {
		if host != "smtp-mail.outlook.com" {
			t.Fatal("wrong submission host")
		}
		client, server := net.Pipe()
		go func() {
			defer close(done)
			defer server.Close()
			server.Write([]byte("220 localhost ESMTP\r\n"))
			buf := make([]byte, 512)
			server.Read(buf)
			server.Write([]byte("250 localhost\r\n"))
			if n, _ := server.Read(buf); n != 0 {
				t.Error("sent data without STARTTLS")
			}
		}()
		return client, nil
	}), "network")
	<-done
}

func TestProvidersAndSMTPValidation(t *testing.T) {
	for address, want := range map[string]string{"x@Outlook.com": "outlook.com", "x@hotmail.com": "outlook.com", "x@live.com": "outlook.com", "x@msn.com": "outlook.com", "x@bing.com": "", "x@YA.ru": "yandex.ru", "x@list.ru": "mail.ru", "x@googlemail.com": "gmail.com", "local": "", "test@example.invalid": ""} {
		if provider(address) != want {
			t.Fatalf("provider for %s", address)
		}
	}
	if _, problem := dial(request{Address: "test@gmail.com"}, nil); problem != "login" {
		t.Fatal("missing password")
	}
	expectError(t, submit(request{}), "login")
	q := request{Address: "test@ya.ru", Password: "test", To: "bad\nname"}
	connect := func(string) (net.Conn, error) { return nil, errors.New("offline") }
	expectError(t, submitWith(q, connect), "recipient")
	q.To = "invalid"
	expectError(t, submitWith(q, connect), "recipient")
	q.To = "test@example.invalid"
	q.ReplyID = "previous@example.invalid"
	expectError(t, submitWith(q, connect), "network")
	q.Files = []string{t.TempDir()}
	expectError(t, submitWith(q, connect), "size")
	q.Files = []string{filepath.Join(t.TempDir(), "missing")}
	expectError(t, submitWith(q, connect), "file")
}

func TestBoundedLinks(t *testing.T) {
	doc, err := html.Parse(strings.NewReader(strings.Repeat(`<a href="https://example.invalid">text</a>`, 1000)))
	if err != nil {
		t.Fatal(err)
	}
	var links []string
	clean(doc, nil, &links)
	var out strings.Builder
	if err := html.Render(&out, doc); err != nil {
		t.Fatal(err)
	}
	if len(links) != maxLinks+1 || strings.Count(out.String(), "tinymail-link:") != maxLinks || strings.Count(out.String(), "text") != 1000 {
		t.Fatal("expected a bounded link list with all text preserved")
	}
}

// tests/storage.ts runs this test binary with its private socket path.
// Only the IMAP dialer is substituted. Login, paging and MIME use real IMAP.
func TestLocalBridge(t *testing.T) {
	if flag.NArg() != 1 {
		t.Skip("started by the Tiny.js storage test")
	}
	c, user := localClient(t)
	deliver(t, user, "From: sender@example.invalid\nSubject: Bridge\nContent-Type: text/plain\n\nhello")
	conn, err := net.Dial("unix", flag.Arg(0))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	run(conn, func(request, func()) (*imapclient.Client, string) { return c, "" })
}

func TestMislabeledHTMLDocument(t *testing.T) {
	c, user := mailbox(t)
	q := deliver(t, user, "Content-Type: text/plain; charset=utf-8\n\n<!DOCTYPE html><html><body><p>Привет</p><script>hidden()</script><img src=\"https://example.invalid/x\"></body></html>")
	data := execute(c, q)
	markup, _ := data["html"].(string)
	if !strings.Contains(markup, "<p>Привет</p>") || strings.Contains(markup, "script") || data["remote"] != true || data["text"] != "Привет" {
		t.Errorf("expected cleaned HTML, got %q", data["text"])
	}
	page := execute(c, request{Op: "page", Folder: "INBOX", Limit: 50})
	if got := page["messages"].([]message)[0].Preview; got != "Привет" {
		t.Errorf("preview: %q", got)
	}
	plain := "Пример кода: <p>Привет</p>"
	body := execute(c, deliver(t, user, "Content-Type: text/plain\n\n"+plain))
	if body["text"] != plain || body["html"] != nil {
		t.Fatal("literal text interpreted as HTML")
	}
}
