package main

import (
	"bufio"
	"crypto/tls"
	"encoding/json"
	"mime"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-message/charset"
)

type request struct {
	To, Subject, Body, ReplyID                   string
	Files, Forward                               []string
	Destination, File                            string
	Attachment, Limit                            int
	Unread, CreateArchive                        bool
	Serial                                       int
	Op, Address, Password, Folder, Filter, Query string
	Before, UID                                  imap.UID
	Validity                                     uint32
	Known                                        []imap.UID
}
type result map[string]any

const operationTimeout = 90 * time.Second

func main() {
	if len(os.Args) != 2 {
		return
	}
	conn, err := net.Dial("unix", os.Args[1])
	if err != nil {
		return
	}
	defer conn.Close()
	run(conn, dial)
}

func run(conn net.Conn, connect func(request, func()) (*imapclient.Client, string)) {
	dec, enc := bufio.NewReader(conn), json.NewEncoder(conn)
	var mu sync.Mutex
	send := func(data result) {
		mu.Lock()
		defer mu.Unlock()
		if enc.Encode(data) != nil {
			conn.Close()
		}
	}
	workers := map[string]chan request{}
	for {
		line, err := dec.ReadBytes('\n')
		if err != nil {
			for _, queue := range workers {
				close(queue)
			}
			return
		}
		req, ok := decode(line)
		if !ok {
			send(result{"serial": req.Serial, "error": "invalid"})
			continue
		}
		if req.Op == "submit" {
			go func(q request) {
				res := submit(q)
				res["serial"] = q.Serial
				send(res)
			}(req)
			continue
		}
		const maxQueued = 32
		queue := workers[req.Address]
		if queue == nil {
			// Reserve one slot for disconnect so it can always finish in order.
			queue = make(chan request, maxQueued+1)
			workers[req.Address] = queue
			go serve(queue, send, connect)
		}
		if req.Op == "disconnect" {
			delete(workers, req.Address)
		} else if len(queue) >= maxQueued {
			send(result{"serial": req.Serial, "error": "busy"})
			continue
		}
		queue <- req
	}
}

// Microsoft uses XOAUTH2 for both IMAP and SMTP.
type xoauth2 struct{ address, token string }

func (a xoauth2) Start() (string, []byte, error) {
	return "XOAUTH2", []byte("user=" + a.address + "\x01auth=Bearer " + a.token + "\x01\x01"), nil
}

// An error challenge requires an empty response, never a second credential.
func (xoauth2) Next([]byte) ([]byte, error) { return []byte{}, nil }

func provider(address string) string {
	_, domain, ok := strings.Cut(address, "@")
	if !ok {
		return ""
	}
	switch strings.ToLower(domain) {
	case "mail.ru", "bk.ru", "list.ru", "inbox.ru", "internet.ru":
		return "mail.ru"
	case "outlook.com", "hotmail.com", "live.com", "msn.com":
		return "outlook.com"
	case "gmail.com", "googlemail.com":
		return "gmail.com"
	case "yandex.ru", "ya.ru", "yandex.com", "yandex.kz", "yandex.by", "yandex.ua":
		return "yandex.ru"
	}
	return ""
}

func dial(req request, changed func()) (*imapclient.Client, string) {
	domain := provider(req.Address)
	if domain == "" {
		return nil, "provider"
	}
	host := "imap." + domain
	if domain == "outlook.com" {
		host = "outlook.office365.com"
	}
	if req.Password == "" {
		return nil, "login"
	}
	client, err := imapclient.DialTLS(host+":993", &imapclient.Options{
		Dialer:      &net.Dialer{Timeout: 10 * time.Second},
		TLSConfig:   &tls.Config{MinVersion: tls.VersionTLS12},
		WordDecoder: &mime.WordDecoder{CharsetReader: charset.Reader},
		UnilateralDataHandler: &imapclient.UnilateralDataHandler{
			Mailbox: func(data *imapclient.UnilateralDataMailbox) {
				if data.NumMessages != nil {
					changed()
				}
			},
			Expunge: func(uint32) { changed() },
			Fetch:   func(*imapclient.FetchMessageData) { changed() },
		},
	})
	if err != nil {
		return nil, "network"
	}
	return client, ""
}

// Each account serializes commands on its own connection. Only INBOX is watched.
func serve(queue <-chan request, send func(result), connect func(request, func()) (*imapclient.Client, string)) {
	var client *imapclient.Client
	var address string
	var watching atomic.Bool
	changes := make(chan struct{}, 1)
	notify := func() {
		if watching.Load() {
			select {
			case changes <- struct{}{}:
			default:
			}
		}
	}
	var idle *imapclient.IdleCommand
	var closed <-chan struct{}
	var poll <-chan time.Time
	var interval time.Duration
	var inbox *imap.SelectData
	reset := func() {
		watching.Store(false)
		if client != nil {
			client.Close()
		}
		client = nil
		idle = nil
		closed = nil
		poll = nil
		inbox = nil
	}
	defer reset()
	offline := func() {
		reset()
		send(result{"account": address, "event": "offline"})
	}
	var canIdle bool
	for {
		var req request
		select {
		case req = <-queue:
			if req.Op == "" {
				return
			}
		case <-closed:
			offline()
			continue
		case <-changes:
			if client != nil {
				send(result{"account": address, "event": "change"})
			}
			continue
		case <-poll:
			poll = time.After(interval)
			send(result{"account": address, "event": "change"})
			continue
		}
		var timer *time.Timer
		reply := func(r result) {
			if timer != nil {
				timer.Stop()
			}
			r["serial"] = req.Serial
			send(r)
		}
		if req.Op == "disconnect" {
			reset()
			reply(result{})
			return
		}
		if req.Op == "login" {
			reset()
			address = req.Address
			var problem string
			client, problem = connect(req, notify)
			if problem != "" {
				reply(result{"error": problem})
				continue
			}
		}
		if client == nil {
			reply(result{"error": "offline"})
			continue
		}
		// Start only when dequeued. Capture this connection, never a later login.
		current := client
		timer = time.AfterFunc(operationTimeout, func() { current.Close() })
		if req.Op == "login" {
			var err error
			if provider(req.Address) == "outlook.com" {
				err = client.Authenticate(xoauth2{req.Address, req.Password})
			} else {
				err = client.Login(req.Address, req.Password).Wait()
			}
			req.Password = ""
			if err != nil {
				reset()
				problem := "network"
				if e, ok := err.(*imap.Error); ok && e.Type == imap.StatusResponseTypeNo {
					problem = "login"
				}
				reply(result{"error": problem})
				continue
			}
			closed = client.Closed()
			canIdle = client.Caps().Has(imap.CapIdle)
		}
		if idle != nil {
			err := idle.Close()
			if err == nil {
				err = idle.Wait()
			}
			idle = nil
			if err != nil {
				offline()
				reply(result{"error": "offline"})
				continue
			}
		}
		// During commands outside INBOX, reconcile UIDNEXT on return.
		watching.Store(req.Folder == "INBOX" || req.Op == "folders")
		data := execute(client, req)
		if selected := client.Mailbox(); selected == nil || selected.Name != "INBOX" || req.Op == "move" || req.Op == "seen" {
			watching.Store(true)
			box, err := client.Select("INBOX", &imap.SelectOptions{ReadOnly: true}).Wait()
			if err != nil {
				reply(data)
				offline()
				continue
			}
			if inbox != nil && (box.UIDValidity != inbox.UIDValidity || box.UIDNext != inbox.UIDNext || box.NumMessages != inbox.NumMessages) {
				notify()
			}
			inbox = box
		}
		// Count the entire inbox without fetching older messages or counting
		// the same message again under a provider label.
		firstInbox := req.Op == "page" && req.Folder == "INBOX" && req.Before == 0 && req.Query == "" && req.Filter == ""
		if firstInbox || (req.Op == "seen" && req.Folder == "INBOX") || (req.Op == "move" && (req.Folder == "INBOX" || req.Destination == "INBOX")) {
			status, err := client.Status("INBOX", &imap.StatusOptions{NumUnseen: true}).Wait()
			if err == nil && status.NumUnseen != nil {
				send(result{"event": "unseen", "account": address, "count": *status.NumUnseen})
			}
		}
		watching.Store(true)
		if canIdle {
			var err error
			idle, err = client.Idle()
			if err != nil {
				canIdle = false
				idle = nil
			}
		}
		// Even an IDLE connection can miss changes across SELECT or a lost push.
		period := time.Minute
		if canIdle {
			period = 15 * time.Minute
		}
		if poll == nil || interval != period {
			interval = period
			poll = time.After(interval)
		}
		data["idle"] = canIdle
		reply(data)
	}
}
