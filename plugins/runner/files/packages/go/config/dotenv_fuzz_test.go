package config

import (
	"regexp"
	"strings"
	"testing"
)

// The root .env is edited by hand, copied between machines and pasted
// into; parseDotenv is the only thing between it and the process
// environment.

func dotenvSeeds(f *testing.F) {
	for _, s := range []string{
		"RUNNER_PORT=3006", "export RUNNER_ENV=development", "# comment", "", "   ",
		"KEY=plain # comment", "KEY=a#b", `KEY="quoted # keep"`, `KEY="quoted" # comment`,
		`KEY='single' # comment`, `KEY="line\nbreak"`, "KEY='", `KEY="`, "KEY=", "KEY= padded ",
		"=value", " = ", "NO_EQUALS", "KEY==x", "export =x", "export KEY", "K EY=1",
		"KEY=nul\x00byte", "KE\x00Y=1", "KEY=\"a\"\"b\"", "\ufeffKEY=bom",
		"KEY=\"two\nlines\"\nNEXT=1", "KEY=`tick`", "KEY: yaml",
	} {
		f.Add(s)
	}
}

// validKey is the key grammar `dotenv` (and so `@flama/env`) accepts.
var validKey = regexp.MustCompile(`^[\w.-]+$`)

// FuzzParseDotenv: whatever a file holds, what comes out is something the
// process can set. os.Setenv refuses an empty key, a key with `=` and any
// NUL, and the loader would turn that refusal into a failed boot.
func FuzzParseDotenv(f *testing.F) {
	dotenvSeeds(f)
	f.Fuzz(func(t *testing.T, src string) {
		for key, value := range parseDotenv(src) {
			if !validKey.MatchString(key) {
				t.Fatalf("%q yielded key %q", src, key)
			}
			if strings.ContainsRune(value, 0) {
				t.Fatalf("%q yielded a value with NUL", src)
			}
		}
	})
}

// FuzzQuotedValueRoundTrip writes a value the way someone would in .env —
// quoted, optionally followed by a comment — and expects it back exactly.
// Single quotes are literal, so any value without a quote survives them; one
// that ends in a backslash escapes the closing quote, as it does for `dotenv`.
func FuzzQuotedValueRoundTrip(f *testing.F) {
	f.Add("value", "", false)
	f.Add("with # hash", "trailing note", true)
	f.Add("  spaced  ", "", true)
	f.Add("", "empty", true)
	f.Add(`back\slash "dq"`, "x", false)
	f.Add("two\nlines", "x", false)
	f.Fuzz(func(t *testing.T, value, comment string, export bool) {
		if strings.ContainsAny(value, "'\r\x00") || strings.HasSuffix(value, `\`) || strings.ContainsAny(comment, "'\r\n\x00") {
			return
		}
		line := "KEY='" + value + "'"
		if comment != "" {
			line += " # " + comment
		}
		if export {
			line = "export " + line
		}
		if got, ok := parseDotenv(line)["KEY"]; !ok || got != value {
			t.Fatalf("%q: got value %q ok %v, want %q", line, got, ok, value)
		}
	})
}
