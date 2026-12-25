package config

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"testing"
)

// The cases are what the `dotenv` package answers, which `@flama/env` loads
// the same file with: a difference here is one .env read two ways by the API
// and a Go service.
func TestParseDotenvReadsAFileAsTheNodeLoaderDoes(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "dotenv-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name   string
		File   string
		Values map[string]string
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) == 0 {
		t.Fatal("the fixture holds no cases")
	}
	for _, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			if got := parseDotenv(c.File); !maps.Equal(got, c.Values) {
				t.Errorf("parseDotenv(%q)\n got %q\nwant %q", c.File, got, c.Values)
			}
		})
	}
}
