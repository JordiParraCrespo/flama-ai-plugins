package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func lookup(m map[string]string) Lookup {
	return func(k string) (string, bool) { v, ok := m[k]; return v, ok }
}

func TestEnvCollectsEveryError(t *testing.T) {
	e := NewEnv(lookup(map[string]string{"PORT": "abc", "TTL": "soon", "FLAG": "maybe", "SECRET": "short"}))
	if e.Int("PORT", 1) != 1 || e.Duration("TTL", time.Second) != time.Second || e.Bool("FLAG", false) || e.Secret("SECRET", 32) != "short" {
		t.Fatal("defaults should be returned on failure")
	}
	err := e.Err()
	for _, want := range []string{"PORT", "TTL", "FLAG", "SECRET"} {
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("error should mention %s: %v", want, err)
		}
	}
}

func TestEnvBlankIsAbsent(t *testing.T) {
	e := NewEnv(lookup(map[string]string{"A": "  ", "B": "x"}))
	if e.Optional("A") != "" || e.String("A", "d") != "d" || e.Optional("B") != "x" {
		t.Fatal("blank must read as unset")
	}
	if e.Err() != nil {
		t.Fatal(e.Err())
	}
}

// One line os.Setenv refuses, a NUL in its value or no key at all, must not
// keep the service from booting.
func TestLoadDotenvSkipsLinesItCannotSet(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("=oops\nFLAMA_DOTENV_NUL=a\x00b\nFLAMA_DOTENV_TEST=ok\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("FLAMA_DOTENV_TEST", "")
	os.Unsetenv("FLAMA_DOTENV_TEST")
	if err := LoadDotenv(dir); err != nil {
		t.Fatalf("a malformed line failed the load: %v", err)
	}
	if got := os.Getenv("FLAMA_DOTENV_TEST"); got != "ok" {
		t.Fatalf("valid line after the bad one not applied: %q", got)
	}
}
