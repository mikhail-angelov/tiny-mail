package main

import (
	"bytes"
	"encoding/json"
	"strings"
)

func decode(line []byte) (request, bool) {
	var envelope struct {
		Serial int
		Op     string
	}
	var q request
	if json.Unmarshal(line, &envelope) != nil || envelope.Serial <= 0 {
		return request{Serial: envelope.Serial}, false
	}
	decoder := json.NewDecoder(bytes.NewReader(line))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&q) != nil || strings.TrimSpace(q.Address) == "" {
		return request{Serial: envelope.Serial}, false
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(line, &fields) != nil {
		return q, false
	}
	for _, v := range fields {
		if string(v) == "null" {
			return q, false
		}
	}
	if (q.HeadersOnly && q.Op != "page") || (q.TextOnly && q.Op != "read") {
		return q, false
	}
	source := q.Folder != "" && q.Validity != 0 && q.UID != 0
	switch envelope.Op {
	case "login":
		return q, q.Password != ""
	case "submit":
		return q, q.Password != "" && q.To != ""
	case "folders", "disconnect":
		return q, true
	case "read":
		return q, source
	case "markFolderRead":
		return q, q.Folder != "" && len(fields) == 4
	case "seen":
		return q, source && fields["unread"] != nil
	case "move":
		return q, source && q.Destination != "" && q.Folder != q.Destination && (!q.CreateArchive || q.Destination == "Archive")
	case "attachment":
		return q, source && ((q.File != "" && fields["attachment"] != nil && q.Attachment >= 0) || len(q.Forward) > 0)
	case "page":
		if q.Folder == "" || q.UID != 0 || q.Limit < 1 || q.Limit > 100 || len(q.Known) > q.Limit || (q.Before == 0 && fields["before"] != nil) || (q.Validity == 0 && (q.Before != 0 || len(q.Known) > 0)) {
			return q, false
		}
		for _, id := range q.Known {
			if id == 0 {
				return q, false
			}
		}
		return q, q.Filter == "" || q.Filter == "unread" || q.Filter == "flagged"
	}
	return q, false
}
