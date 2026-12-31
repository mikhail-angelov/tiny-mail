package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"golang.org/x/net/html"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
)

func TestProtocolIsolation(t *testing.T) {
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	a.SetDeadline(time.Now().Add(4 * time.Second))
	go run(b, dial)
	decoder := json.NewDecoder(a)
	for i, body := range []string{
		`"op":"page","before":4294967296`,
		`"op":"read","uid":"1"`,
		`"op":"seen","folder":"INBOX","uid":3,"validity":2,"unread":null`,
		`"op":"page","limit":50,"folder":"INBOX","filter":"other"`,
		`"op":"unknown"`,
		`"op":"disconnect"`,
	} {
		_, err := io.WriteString(a, `{"serial":42,"address":"local",`+body+"}\n")
		if err != nil {
			t.Fatal(err)
		}
		var got result
		if err := decoder.Decode(&got); err != nil {
			t.Fatal(err)
		}
		if got["serial"] != float64(42) || (got["error"] == "invalid") != (i < 5) {
			t.Fatalf("%d: %v", i, got)
		}
	}
}

func TestMIMEAndOutcomes(t *testing.T) {
	part := &imap.BodyStructureSinglePart{Type: "text", Subtype: "plain", Encoding: "quoted-printable", Params: map[string]string{"charset": "utf-8"}}
	if previewText(part, []byte(" test=20 =C3=A9\r\n")) != "test é" {
		t.Fatal("MIME preview")
	}
	rejected := &imap.Error{Type: imap.StatusResponseTypeNo}
	if writeResult(io.EOF, true)["outcome"] != "unknown" || writeResult(rejected, true)["outcome"] != "rejected" || writeResult(rejected, false)["outcome"] != "unknown" {
		t.Fatal("write outcome")
	}
}

func local(t *testing.T) net.Listener {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	return l
}

type withDelivery struct {
	imapserver.SessionMove
	work    bool
	deliver func() error
}

func (s *withDelivery) Select(name string, options *imap.SelectOptions) (*imap.SelectData, error) {
	s.work = name == "Work"
	return s.SessionMove.Select(name, options)
}
func (s *withDelivery) Fetch(w *imapserver.FetchWriter, set imap.NumSet, opt *imap.FetchOptions) error {
	if s.work && len(opt.BodySection) > 0 && s.deliver != nil {
		if err := s.deliver(); err != nil {
			return err
		}
		s.deliver = nil
	}
	return s.SessionMove.Fetch(w, set, opt)
}

func TestInboxDuringAttachment(t *testing.T) {
	const name = "local"
	const content = "From: local@example.invalid\r\nSubject: test\r\nContent-Type: text/plain\r\n\r\nhello\r\n"
	const attachment = "Subject: local\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=test.txt\r\n\r\nfile\r\n--b--\r\n"
	mem := imapmemserver.New()
	user := imapmemserver.NewUser(name, "test")
	mem.AddUser(user)
	for _, folder := range []string{"INBOX", "Work"} {
		if err := user.Create(folder, nil); err != nil {
			t.Fatal(err)
		}
	}
	msg, err := user.Append("Work", strings.NewReader(attachment), &imap.AppendOptions{})
	if err != nil {
		t.Fatal(err)
	}
	l := local(t)
	srv := imapserver.New(&imapserver.Options{InsecureAuth: true,
		Caps: imap.CapSet{imap.CapIMAP4rev1: {}, imap.CapIdle: {}, imap.CapMove: {}},
		NewSession: func(*imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return &withDelivery{SessionMove: mem.NewSession().(imapserver.SessionMove), deliver: func() error {
				_, err := user.Append("INBOX", strings.NewReader(content), &imap.AppendOptions{Flags: []imap.Flag{imap.FlagFlagged}})
				return err
			}}, nil, nil
		}})
	go srv.Serve(l)
	defer srv.Close()
	queue := make(chan request, 1)
	replies := make(chan result, 16)
	go serve(queue, func(r result) { replies <- r }, func(request, func()) (*imapclient.Client, string) {
		c, err := imapclient.DialInsecure(l.Addr().String(), nil)
		if err != nil {
			return nil, "offline"
		}
		return c, ""
	})
	defer close(queue)
	next := func() result {
		t.Helper()
		select {
		case r := <-replies:
			if r["error"] != nil {
				t.Fatal(r)
			}
			return r
		case <-time.After(5 * time.Second):
			t.Fatal("missing response or INBOX event")
			return nil
		}
	}
	queue <- request{Serial: 1, Op: "login", Address: name, Password: "test"}
	login := next()
	if login["idle"] != true {
		t.Fatal("expected IDLE")
	}
	var foundWork bool
	for _, f := range login["folders"].([]result) {
		if f["name"] == "Work" && f["unseen"] == uint32(1) && f["total"] == uint32(1) {
			foundWork = true
		}
	}
	if !foundWork {
		t.Fatal("missing server counts for Work")
	}
	file := filepath.Join(t.TempDir(), "test.txt")
	queue <- request{Serial: 2, Op: "attachment", Folder: "Work", UID: msg.UID, Validity: msg.UIDValidity, File: file}
	if next()["serial"] != 2 || next()["event"] != "change" {
		t.Fatal("missed delivery")
	}
	if b, err := os.ReadFile(file); err != nil || strings.TrimSpace(string(b)) != "file" {
		t.Fatal("attachment read failed", err)
	}
	queue <- request{Serial: 3, Op: "page", Folder: "INBOX", Limit: 50}
	if r := next(); r["event"] != "counts" || r["folders"].([]result)[0]["unseen"] != uint32(1) || r["folders"].([]result)[0]["flagged"] != uint32(1) {
		t.Fatal("expected one unseen message")
	}
	page := next()
	rows := page["messages"].([]message)
	if len(rows) != 1 || !rows[0].Unread {
		t.Fatal("missing new mail")
	}
	q := request{Serial: 4, Op: "seen", Folder: "INBOX", UID: rows[0].UID, Validity: page["validity"].(uint32)}
	queue <- q
	if r := next(); r["event"] != "counts" || r["folders"].([]result)[0]["unseen"] != uint32(0) {
		t.Fatal("expected a cleared badge")
	}
	if next()["outcome"] != "confirmed" {
		t.Fatal("STORE failed")
	}
	q.Op = "move"
	q.Destination = "Archive"
	q.CreateArchive = true
	queue <- q
	if r := next(); r["event"] != "counts" || r["folders"].([]result)[0]["unseen"] != uint32(0) || r["folders"].([]result)[0]["flagged"] != uint32(0) || len(r["folders"].([]result)) != 2 || r["folders"].([]result)[1]["total"] != uint32(1) {
		t.Fatal("move must update both folders")
	}
	if next()["outcome"] != "confirmed" {
		t.Fatal("MOVE failed")
	}
}

type smtpSink struct{ data chan string }

func (*smtpSink) Reset()                               {}
func (*smtpSink) Logout() error                        { return nil }
func (*smtpSink) Mail(string, *smtp.MailOptions) error { return nil }
func (*smtpSink) Rcpt(string, *smtp.RcptOptions) error { return nil }
func (s *smtpSink) Data(r io.Reader) error             { b, err := io.ReadAll(r); s.data <- string(b); return err }
func (*smtpSink) AuthMechanisms() []string             { return []string{"PLAIN"} }
func (*smtpSink) Auth(string) (sasl.Server, error) {
	return sasl.NewPlainServer(func(string, string, string) error { return nil }), nil
}

func TestSubmitLocal(t *testing.T) {
	l := local(t)
	data := make(chan string, 1)
	srv := smtp.NewServer(smtp.BackendFunc(func(*smtp.Conn) (smtp.Session, error) { return &smtpSink{data}, nil }))
	srv.AllowInsecureAuth = true
	srv.Domain = "example.invalid"
	go srv.Serve(l)
	defer srv.Close()
	path := filepath.Join(t.TempDir(), "example.txt")
	if err := os.WriteFile(path, []byte("attachment"), 0600); err != nil {
		t.Fatal(err)
	}
	res := submitWith(request{Address: "local@gmail.com", Password: "test", To: "local@example.invalid", Body: "text", Subject: "subject", Files: []string{path}}, func(string) (net.Conn, error) {
		return net.Dial("tcp", l.Addr().String())
	})
	if res["error"] != nil {
		t.Fatal(res)
	}
	if msg := <-data; !strings.Contains(msg, "example.txt") || !strings.Contains(msg, "Subject: subject") {
		t.Fatal("missing MIME content")
	}
}

func TestUIDPlusWithoutMove(t *testing.T) {
	mem := imapmemserver.New()
	user := imapmemserver.NewUser("local", "test")
	mem.AddUser(user)
	if err := user.Create("INBOX", nil); err != nil {
		t.Fatal(err)
	}
	msg, err := user.Append("INBOX", strings.NewReader("Subject: test\r\n\r\nhello\r\n"), &imap.AppendOptions{})
	if err != nil {
		t.Fatal(err)
	}
	l := local(t)
	srv := imapserver.New(&imapserver.Options{InsecureAuth: true,
		Caps: imap.CapSet{imap.CapIMAP4rev1: {}, imap.CapUIDPlus: {}},
		NewSession: func(*imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return mem.NewSession(), nil, nil
		}})
	go srv.Serve(l)
	defer srv.Close()
	var trace bytes.Buffer
	c, err := imapclient.DialInsecure(l.Addr().String(), &imapclient.Options{DebugWriter: &trace})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if err := c.Login("local", "test").Wait(); err != nil {
		t.Fatal(err)
	}
	r := execute(c, request{Op: "move", Folder: "INBOX", UID: msg.UID, Validity: msg.UIDValidity, Destination: "missing"})
	box, err := c.Select("INBOX", nil).Wait()
	if err != nil {
		t.Fatal(err)
	}
	c.Close()
	sentDelete := strings.Contains(trace.String(), "UID STORE") || strings.Contains(trace.String(), "UID EXPUNGE")
	if box.NumMessages != 1 || sentDelete || r["error"] != "unsupportedMove" {
		t.Fatalf("remaining originals=%d, delete attempted=%v, result=%v", box.NumMessages, sentDelete, r)
	}
}

func TestCleanMail(t *testing.T) {
	doc, err := html.Parse(strings.NewReader(`<meta http-equiv="refresh" content="1"><script>bad()</script><a href="https://example.invalid/" onclick="bad()">safe</a><iframe></iframe>`))
	if err != nil {
		t.Fatal(err)
	}
	var links []string
	clean(doc, map[string][]*html.Attribute{}, &links)
	var b strings.Builder
	if err := html.Render(&b, doc); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"script", "onclick", "<iframe", "http-equiv", "example.invalid"} {
		if strings.Contains(b.String(), bad) {
			t.Fatalf("retained %s", bad)
		}
	}
	if len(links) != 1 || !strings.Contains(b.String(), "safe") {
		t.Fatal("missing safe link")
	}
}

// Mail.ru can return a NIL multipart boundary in the extended structure.
// Exercise the real client decoder and the page request, with no mailbox data.
func TestMailRuInbox(t *testing.T) {
	conn, peer := net.Pipe()
	defer peer.Close()
	peer.SetDeadline(time.Now().Add(4 * time.Second))
	go func() {
		defer peer.Close()
		fmt.Fprint(peer, "* PREAUTH [CAPABILITY IMAP4rev1] local\r\n")
		lines := bufio.NewScanner(peer)
		for lines.Scan() {
			cmd := lines.Text()
			tag, _, _ := strings.Cut(cmd, " ")
			switch {
			case strings.Contains(cmd, "EXAMINE"):
				fmt.Fprint(peer, "* 1 EXISTS\r\n* OK [UIDVALIDITY 9] ready\r\n")
			case strings.Contains(cmd, "FETCH"):
				body := "BODY ((\"TEXT\" \"PLAIN\" NIL NIL NIL \"7BIT\" 12 1) \"alternative\")"
				if strings.Contains(cmd, "BODYSTRUCTURE") {
					body = "BODYSTRUCTURE ((\"TEXT\" \"PLAIN\" NIL NIL NIL \"7BIT\" 12 1 NIL NIL NIL NIL) \"alternative\" (\"boundary\" NIL))"
				}
				fmt.Fprintf(peer, "* 1 FETCH (UID 42 FLAGS () INTERNALDATE \"17-Jan-2026 10:00:00 +0000\" ENVELOPE (NIL \"sample\" NIL NIL NIL NIL NIL NIL NIL NIL) %s)\r\n", body)
			}
			fmt.Fprintf(peer, "%s OK done\r\n", tag)
		}
	}()
	c := imapclient.New(conn, nil)
	defer c.Close()
	r := execute(c, request{Op: "page", Address: "test@mail.ru", Folder: "INBOX", Limit: 50, Validity: 9, Known: []imap.UID{42}})
	expectError(t, r, "")
	if rows := r["messages"].([]message); len(rows) != 1 || rows[0].UID != 42 {
		t.Fatal("missing inbox message")
	}
}
