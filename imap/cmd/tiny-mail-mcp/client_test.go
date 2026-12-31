package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestClientProfiles(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", home)
	_, first := clientProfile("Pi")
	_, again := clientProfile("Pi")
	_, other := clientProfile("OpenCode")
	if first == "" || first != again || other == "" || first == other {
		t.Fatal("need a stable profile per client")
	}
	_, bad := clientProfile("Pi\nspoof")
	if bad != "" {
		t.Fatal("invalid client persisted")
	}
	base, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(base, "com.mikhailangelov.tinymail", "mcp-clients")
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if _, unsafe := clientProfile("Pi"); unsafe != "" {
		t.Fatal("non-private directory reused")
	}
}
