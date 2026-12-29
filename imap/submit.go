package main

import (
	"bytes"
	"crypto/tls"
	"io"
	"mime"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/emersion/go-message/mail"
	"github.com/emersion/go-sasl"
	"github.com/emersion/go-smtp"
)

const attachmentLimit int64 = 25 << 20

const outlookSMTP = "smtp-mail.outlook.com"

func submit(q request) result {
	return submitWith(q, func(host string) (net.Conn, error) {
		if host == outlookSMTP {
			return net.DialTimeout("tcp", host+":587", 12*time.Second)
		}
		return tls.DialWithDialer(&net.Dialer{Timeout: 12 * time.Second}, "tcp", host+":465", &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
	})
}

func submitWith(q request, connect func(string) (net.Conn, error)) result {
	domain := provider(q.Address)
	if domain == "" || q.Password == "" {
		return result{"error": "login"}
	}
	if strings.ContainsAny(q.To+q.Subject+q.Address+q.ReplyID, "\r\n\x00") {
		return result{"error": "recipient"}
	}
	from, err := mail.ParseAddress(q.Address)
	if err != nil || from.Address != q.Address {
		return result{"error": "recipient"}
	}
	recipients, err := mail.ParseAddressList(q.To)
	if err != nil || len(recipients) == 0 {
		return result{"error": "recipient"}
	}
	var to []string
	for _, r := range recipients {
		to = append(to, r.Address)
	}
	var h mail.Header
	h.SetAddressList("From", []*mail.Address{from})
	h.SetAddressList("To", recipients)
	h.SetSubject(q.Subject)
	h.SetDate(time.Now())
	if h.GenerateMessageIDWithHostname(domain) != nil {
		return result{"error": "format"}
	}
	if q.ReplyID != "" && !strings.ContainsAny(q.ReplyID, " <>\t") {
		h.SetMsgIDList("In-Reply-To", []string{q.ReplyID})
		h.SetMsgIDList("References", []string{q.ReplyID})
	}
	var msg bytes.Buffer
	writer, err := mail.CreateWriter(&msg, h)
	if err != nil {
		return result{"error": "format"}
	}
	var text mail.InlineHeader
	text.SetContentType("text/plain", map[string]string{"charset": "utf-8"})
	w, err := writer.CreateSingleInline(text)
	if err != nil {
		return result{"error": "format"}
	}
	if _, err = io.WriteString(w, strings.ReplaceAll(strings.ReplaceAll(q.Body, "\r\n", "\n"), "\n", "\r\n")); err != nil || w.Close() != nil {
		return result{"error": "format"}
	}
	remaining := attachmentLimit
	for _, path := range q.Files {
		f, err := os.Open(path)
		if err != nil {
			return result{"error": "file"}
		}
		info, err := f.Stat()
		if err != nil || !info.Mode().IsRegular() || info.Size() > remaining {
			f.Close()
			return result{"error": "size"}
		}
		var a mail.AttachmentHeader
		kind := mime.TypeByExtension(filepath.Ext(path))
		if kind == "" {
			kind = "application/octet-stream"
		}
		a.Set("Content-Type", kind)
		a.SetFilename(filepath.Base(path))
		part, err := writer.CreateAttachment(a)
		if err != nil {
			f.Close()
			return result{"error": "format"}
		}
		n, err := io.Copy(part, io.LimitReader(f, remaining+1))
		f.Close()
		if err != nil || n != info.Size() || part.Close() != nil {
			return result{"error": "file"}
		}
		remaining -= n
	}
	if writer.Close() != nil {
		return result{"error": "format"}
	}
	host := "smtp." + domain
	if domain == "outlook.com" {
		host = outlookSMTP
	}
	conn, err := connect(host)
	if err != nil {
		return result{"error": "network"}
	}
	timer := time.AfterFunc(operationTimeout, func() { conn.Close() })
	defer timer.Stop()
	var client *smtp.Client
	var auth sasl.Client
	if host == outlookSMTP {
		client, err = smtp.NewClientStartTLS(conn, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
		if err != nil {
			return result{"error": "network"}
		}
		auth = xoauth2{q.Address, q.Password}
	} else {
		client = smtp.NewClient(conn)
		auth = sasl.NewPlainClient("", q.Address, q.Password)
	}
	defer client.Close()
	client.CommandTimeout = 20 * time.Second
	client.SubmissionTimeout = 45 * time.Second
	if err := client.Auth(auth); err != nil {
		return result{"error": "smtpLogin"}
	}
	if maxSize, ok := client.MaxMessageSize(); ok && msg.Len() > maxSize {
		return result{"error": "size"}
	}
	if client.SendMail(q.Address, to, &msg) != nil {
		return result{"error": "submission"}
	}
	client.Quit()
	return result{}
}
