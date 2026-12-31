package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

var clientName = regexp.MustCompile(`^[a-zA-Z0-9@_./ +:-]{1,80}$`)

// A client name is a display label, never a credential. Scope the private
// adapter credential to that name and the executable that launched the adapter.
func clientProfile(name string) (string, string) {
	if !clientName.MatchString(name) || strings.TrimSpace(name) == "" {
		return "MCP", ""
	}
	parent := os.Getppid()
	path, err := os.Readlink(fmt.Sprintf("/proc/%d/exe", parent))
	if err != nil {
		// On macOS ps can report only argv[0]. The first txt mapping
		// is the launcher's executable, independent of how it was invoked.
		out, err := exec.Command("/usr/sbin/lsof", "-nP", "-a", "-p", strconv.Itoa(parent), "-d", "txt", "-Fn").Output()
		if err != nil {
			return name, ""
		}
		for _, line := range strings.Split(string(out), "\n") {
			if strings.HasPrefix(line, "n/") {
				path = line[1:]
				break
			}
		}
	}
	base, err := os.UserConfigDir()
	if err != nil || !filepath.IsAbs(path) || parent <= 1 || os.Getppid() != parent {
		return name, ""
	}
	dir := filepath.Join(base, "com.mikhailangelov.tinymail", "mcp-clients")
	if os.MkdirAll(dir, 0700) != nil {
		return name, ""
	}
	st, err := os.Lstat(dir)
	if err != nil || !st.IsDir() || st.Mode().Perm()&0077 != 0 {
		return name, ""
	}
	file := filepath.Join(dir, fmt.Sprintf("%x", sha256.Sum256([]byte(path+"\x00"+name))))
	var raw [32]byte
	if f, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600); err == nil {
		rand.Read(raw[:])
		_, writeErr := f.Write(raw[:])
		if f.Close() != nil || writeErr != nil {
			return name, ""
		}
	} else {
		info, err := os.Lstat(file)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() != 32 {
			return name, ""
		}
		data, err := os.ReadFile(file)
		if err != nil || len(data) != 32 {
			return name, ""
		}
		copy(raw[:], data)
	}
	return name, hex.EncodeToString(raw[:])
}
