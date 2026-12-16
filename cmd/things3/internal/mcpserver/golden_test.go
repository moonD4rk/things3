package mcpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/moond4rk/things3"
	"github.com/moond4rk/things3/cmd/things3/internal/verify"
	"github.com/moond4rk/things3/thingstest"
)

var updateGolden = flag.Bool("update", false, "rewrite testdata/golden from the current server")

// goldenZone is not UTC, so a port that ignores the zone fails on the fixture's completions around midnight UTC.
const goldenZone = "America/New_York"

var goldenDir = filepath.Join("..", "..", "..", "..", "testdata", "golden")

// TestMain pins the zone for the whole package: answers carry local times, and SQLite's localtime follows TZ.
func TestMain(m *testing.M) {
	loc, err := time.LoadLocation(goldenZone)
	if err == nil {
		err = os.Setenv("TZ", goldenZone)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	time.Local = loc
	os.Exit(m.Run())
}

type params = map[string]any

type goldenRow struct {
	name string
	args params
}

type goldenCase struct {
	tool string
	goldenRow
}

// goldenCall is one recorded call. Result holds the error text when the SDK rejected the arguments.
type goldenCall struct {
	Tool      string          `json:"tool"`
	Arguments params          `json:"arguments"`
	IsError   bool            `json:"is_error,omitempty"`
	Result    json.RawMessage `json:"result"`
	URLs      []string        `json:"urls"`
}

// TestGolden holds the server to testdata/golden, the record the TypeScript rewrite replays.
func TestGolden(t *testing.T) {
	rec := &recorder{}
	session, ctx := connect(t, newTestServer(t, Config{Execute: rec.exec, Verify: verify.Options{Sleep: oneShotSleep}}))
	readOnly, _ := connect(t, newTestServer(t, Config{ReadOnly: true}))

	files := map[string][]byte{
		"meta.json": encodeGolden(t, map[string]string{
			"fixture":   "testdata/main.sqlite",
			"now":       thingstest.Now().Format(time.RFC3339),
			"time_zone": goldenZone,
		}),
		"server.json":           serverListing(t, ctx, session),
		"server_read_only.json": serverListing(t, ctx, readOnly),
	}
	for _, c := range goldenCases() {
		path := filepath.Join(c.tool, c.name+".json")
		if _, dup := files[path]; dup {
			t.Fatalf("duplicate golden case %s", path)
		}
		files[path] = recordCall(t, ctx, session, rec, c)
	}

	if *updateGolden {
		writeGolden(t, files)
		return
	}
	for _, path := range slices.Sorted(maps.Keys(files)) {
		want, err := os.ReadFile(filepath.Join(goldenDir, path))
		switch {
		case err != nil:
			t.Errorf("%s: %v (run with -update to record it)", path, err)
		case !bytes.Equal(want, files[path]):
			t.Errorf("%s drifted (run with -update if intended): %s", path, firstDiff(want, files[path]))
		}
	}
	for _, path := range staleGolden(t, files) {
		t.Errorf("%s has no golden case (run with -update to remove it)", path)
	}
}

func recordCall(t *testing.T, ctx context.Context, session *mcp.ClientSession, rec *recorder, c goldenCase) []byte {
	t.Helper()
	rec.mu.Lock()
	rec.urls = nil
	rec.mu.Unlock()

	call := goldenCall{Tool: c.tool, Arguments: c.args, URLs: []string{}}
	res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: c.tool, Arguments: c.args})
	switch {
	case err != nil:
		call.IsError = true
		call.Result = encodeGolden(t, err.Error())
	case res.IsError:
		call.IsError = true
		call.Result = encodeGolden(t, contentText(res))
	default:
		call.Result = json.RawMessage(contentText(res))
	}

	rec.mu.Lock()
	call.URLs = append(call.URLs, rec.urls...)
	rec.mu.Unlock()
	// The URL builders read the system clock for today and tomorrow, which would change the file every day.
	args := encodeGolden(t, c.args)
	for _, day := range []time.Time{things3.Today(), things3.Tomorrow()} {
		date := day.Format(time.DateOnly)
		for _, u := range call.URLs {
			if strings.Contains(u, date) && !bytes.Contains(args, []byte(date)) {
				t.Errorf("%s/%s: URL %s carries the system date %s", c.tool, c.name, u, date)
			}
		}
	}
	return encodeGolden(t, call)
}

func serverListing(t *testing.T, ctx context.Context, session *mcp.ClientSession) []byte {
	t.Helper()
	tools, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatalf("list tools: %v", err)
	}
	return encodeGolden(t, struct {
		Instructions string      `json:"instructions"`
		Tools        []*mcp.Tool `json:"tools"`
	}{session.InitializeResult().Instructions, tools.Tools})
}

func encodeGolden(t *testing.T, v any) []byte {
	t.Helper()
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		t.Fatalf("encode golden: %v", err)
	}
	return buf.Bytes()
}

func writeGolden(t *testing.T, files map[string][]byte) {
	t.Helper()
	for _, path := range staleGolden(t, files) {
		if err := os.Remove(filepath.Join(goldenDir, path)); err != nil {
			t.Fatalf("remove stale golden file: %v", err)
		}
	}
	for path, data := range files {
		full := filepath.Join(goldenDir, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
			t.Fatalf("create golden directory: %v", err)
		}
		if err := os.WriteFile(full, data, 0o600); err != nil {
			t.Fatalf("write golden file: %v", err)
		}
	}
}

// staleGolden lists the JSON files under goldenDir that no case produces.
func staleGolden(t *testing.T, files map[string][]byte) []string {
	t.Helper()
	var stale []string
	err := filepath.WalkDir(goldenDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || filepath.Ext(path) != ".json" {
			return err
		}
		rel, err := filepath.Rel(goldenDir, path)
		if _, ok := files[rel]; err == nil && !ok {
			stale = append(stale, rel)
		}
		return err
	})
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("walk golden files: %v", err)
	}
	return stale
}

func firstDiff(want, got []byte) string {
	w, g := strings.Split(string(want), "\n"), strings.Split(string(got), "\n")
	for i := range max(len(w), len(g)) {
		var wl, gl string
		if i < len(w) {
			wl = w[i]
		}
		if i < len(g) {
			gl = g[i]
		}
		if wl != gl {
			return fmt.Sprintf("line %d\n- %s\n+ %s", i+1, wl, gl)
		}
	}
	return "identical lines"
}

func goldenCases() []goldenCase {
	tools := []struct {
		name string
		rows []goldenRow
	}{
		{"list_todos", listTodosRows()},
		{"list_projects", listProjectsRows()},
		{"list_areas", []goldenRow{{"default", params{}}, {"page_2", params{"limit": 1, "page": 2}}}},
		{"list_tags", []goldenRow{{"default", params{}}, {"page_3", params{"limit": 2, "page": 3}}}},
		{"search", searchRows()},
		{"get", getRows()},
		{"open", openRows()},
		{"add_todo", addTodoRows()},
		{"add_project", addProjectRows()},
		{"complete", completeRows()},
		{"schedule", scheduleRows()},
		{"move", moveRows()},
		{"edit", editRows()},
	}
	var cases []goldenCase
	for _, tool := range tools {
		for _, row := range tool.rows {
			cases = append(cases, goldenCase{tool.name, row})
		}
	}
	return cases
}

func listTodosRows() []goldenRow {
	rows := make([]goldenRow, 0, len(viewNames))
	for _, view := range viewNames {
		rows = append(rows, goldenRow{"view_" + view, params{"view": view}})
	}
	return append(rows, []goldenRow{
		{"upcoming_days_0", params{"view": "upcoming", "days": 0}},
		{"upcoming_days_30", params{"view": "upcoming", "days": 30}},
		{"upcoming_days_600", params{"view": "upcoming", "days": 600}},
		{"logbook_days_0", params{"view": "logbook", "days": 0}},
		{"logbook_days_288", params{"view": "logbook", "days": 288}},
		{"logbook_days_289", params{"view": "logbook", "days": 289}},
		{"logbook_days_1465", params{"view": "logbook", "days": 1465}},
		{"logbook_days_1466", params{"view": "logbook", "days": 1466}},
		{"deadlines_days_0", params{"view": "deadlines", "days": 0}},
		{"deadlines_days_7", params{"view": "deadlines", "days": 7}},
		{"project_title", params{"view": "anytime", "project": "Project in Area 1"}},
		{"project_uuid_prefix", params{"view": "anytime", "project": "TCozQq"}},
		{"project_in_today", params{"view": "today", "project": "Project in Area 1"}},
		{"area_title", params{"view": "anytime", "area": "Area 1"}},
		{"area_uuid", params{"view": "today", "area": "DciSFacytdrNG1nRaMJPgY"}},
		{"project_and_area", params{"view": "anytime", "project": "Project in Area 1", "area": "Area 1"}},
		{"logbook_area", params{"view": "logbook", "days": 0, "area": "Area 1"}},
		{"tag_case_insensitive", params{"view": "anytime", "tag": "pending"}},
		{"tag_miss", params{"view": "anytime", "tag": "zzznope"}},
		{"limit_1", params{"view": "anytime", "limit": 1}},
		{"page_1", params{"view": "anytime", "limit": 3, "page": 1}},
		{"page_2", params{"view": "anytime", "limit": 3, "page": 2}},
		{"page_past_end", params{"view": "anytime", "limit": 3, "page": 99}},
		{"limit_max", params{"view": "logbook", "days": 0, "limit": 100}},
		{"error_days_on_inbox", params{"view": "inbox", "days": 3}},
		{"error_days_negative", params{"view": "logbook", "days": -1}},
		{"error_project_not_found", params{"view": "anytime", "project": "zzznope"}},
		{"error_project_ambiguous", params{"view": "anytime", "project": "Project in"}},
		{"error_area_ambiguous", params{"view": "anytime", "area": "Area"}},
		{"rejected_view", params{"view": "bogus"}},
		{"rejected_limit", params{"view": "inbox", "limit": 101}},
		{"rejected_no_view", params{}},
	}...)
}

func listProjectsRows() []goldenRow {
	return []goldenRow{
		{"default", params{}},
		{"status_incomplete", params{"status": "incomplete"}},
		{"status_completed", params{"status": "completed"}},
		{"status_canceled", params{"status": "canceled"}},
		{"status_any", params{"status": "any"}},
		{"area", params{"area": "Area 1"}},
		{"area_any", params{"area": "Area 1", "status": "any"}},
		{"tag_miss", params{"tag": "errand"}},
		{"page_2", params{"status": "any", "limit": 2, "page": 2}},
		{"error_area_not_found", params{"area": "zzznope"}},
		{"rejected_status", params{"status": "bogus"}},
	}
}

func searchRows() []goldenRow {
	return []goldenRow{
		{"title", params{"query": "Today"}},
		{"upper_case", params{"query": "TODAY"}},
		{"notes", params{"query": "notes", "limit": 5}},
		{"miss", params{"query": "zzznomatchzzz"}},
		{"type_todo", params{"query": "Project in Today", "type": "todo"}},
		{"type_project", params{"query": "Project in", "type": "project"}},
		{"status_incomplete", params{"query": "To-Do", "status": "incomplete"}},
		{"status_completed", params{"query": "To-Do", "status": "completed"}},
		{"status_canceled", params{"query": "To-Do", "status": "canceled"}},
		{"tag", params{"query": "To-Do", "tag": "office"}},
		{"trashed_titles", params{"query": "Deleted"}},
		{"page_2", params{"query": "To-Do", "limit": 5, "page": 2}},
		{"percent_sign", params{"query": "%"}},
		{"underscore", params{"query": "_"}},
		{"empty_query", params{"query": ""}},
		{"rejected_type", params{"query": "x", "type": "bogus"}},
	}
}

func getRows() []goldenRow {
	return []goldenRow{
		{"uuid_todo", params{"id": "5pUx6PESj3ctFYbgth1PXY"}},
		{"uuid_project_with_headings", params{"id": "TCozQqXVbB2TJkXXXQj2H9"}},
		{"uuid_project_in_area", params{"id": "3x1QqJqfvZyhtw8NSdnZqG"}},
		{"uuid_prefix", params{"id": "5pUx"}},
		{"uuid_prefix_too_short", params{"id": "5pU"}},
		{"uuid_prefix_wrong_case", params{"id": "5pux"}},
		{"title_exact", params{"id": "To-Do in Inbox"}},
		{"title_substring_checklist", params{"id": "Checklist"}},
		{"title_repeating_instance", params{"id": "Repeating To-Do"}},
		{"title_trashed", params{"id": "Deleted Todo"}},
		{"trashed_todo", params{"id": "A2oPvtt4dXoypeoLc8uYzY"}},
		{"trashed_project", params{"id": "Tc7DABDNNMZvV4ZGB8tLDh"}},
		{"repeating_template", params{"id": "N1PJHsbjct4mb1bhcs7aHa"}},
		{"reminder", params{"id": "7F4vqUNiTvGKaCUfv5pqYG"}},
		{"heading_todo_with_deadline", params{"id": "HbKGAeZKFDkWH5osSBNHvz"}},
		{"tags", params{"id": "W5JYfjY2xtLdmedQKU6caM"}},
		{"completed_project", params{"id": "CmpltdProjTestFixture01"}},
		{"canceled_project", params{"id": "SkLdfSe1MXR5vMV1gMYkHE"}},
		{"someday_project", params{"id": "SmdyProjTestFixture001"}},
		{"heading_uuid", params{"id": "6QpDLSHZMRAUSAeZ9mNvgt"}},
		{"area_uuid", params{"id": "DciSFacytdrNG1nRaMJPgY"}},
		{"ambiguous", params{"id": "To-Do in"}},
		{"not_found", params{"id": "zzznope"}},
		{"empty_id", params{"id": ""}},
	}
}

func openRows() []goldenRow {
	rows := make([]goldenRow, 0, len(openViews))
	for _, view := range openViews {
		rows = append(rows, goldenRow{"view_" + view, params{"view": view}})
	}
	return append(rows, []goldenRow{
		{"target_uuid", params{"target": "5pUx6PESj3ctFYbgth1PXY"}},
		{"target_title_project", params{"target": "Project in Today"}},
		{"target_trashed", params{"target": "A2oPvtt4dXoypeoLc8uYzY"}},
		{"target_template", params{"target": "N1PJHsbjct4mb1bhcs7aHa"}},
		{"query", params{"query": "milk"}},
		{"query_special_characters", params{"query": "R&D 50% done?"}},
		{"error_nothing", params{}},
		{"error_view_and_query", params{"view": "today", "query": "x"}},
		{"error_not_found", params{"target": "zzznope"}},
		{"error_ambiguous", params{"target": "To-Do in"}},
		{"rejected_view", params{"view": "trash"}},
	}...)
}

func addTodoRows() []goldenRow {
	return []goldenRow{
		{"title_only", params{"title": "Buy milk"}},
		{"every_field", params{
			"title": "Plan trip", "notes": "Book flights\nPack", "when": "2025-05-01", "deadline": "2025-05-15",
			"reminder": "09:30", "tags": []string{"Errand", "Home"}, "checklist": []string{"Passport", "Tickets"},
			"project": "Project in Area 1", "heading": "Heading",
		}},
		{"when_date", params{"title": "Call Ann", "when": "2025-05-01"}},
		{"when_evening", params{"title": "Read", "when": "evening"}},
		{"when_evening_reminder", params{"title": "Read", "when": "evening", "reminder": "20:15"}},
		{"when_anytime", params{"title": "Sort photos", "when": "anytime"}},
		{"when_someday", params{"title": "Learn piano", "when": "someday"}},
		{"reminder_without_when", params{"title": "Wake", "reminder": "09:30"}},
		{"area", params{"title": "Chore", "area": "Area 1"}},
		{"project_uuid", params{"title": "Draft", "project": "TCozQqXVbB2TJkXXXQj2H9"}},
		{"special_characters", params{"title": "R&D: 50% done + more?", "notes": "Line 1\nLine 2 #tag é 中文"}},
		{"error_project_and_area", params{"title": "x", "project": "Project in Area 1", "area": "Area 1"}},
		{"error_heading_without_project", params{"title": "x", "heading": "Heading"}},
		{"error_heading_not_found", params{"title": "x", "project": "Project in Area 1", "heading": "zzznope"}},
		{"error_project_not_found", params{"title": "x", "project": "zzznope"}},
		{"error_project_ambiguous", params{"title": "x", "project": "Project in"}},
		{"error_project_trashed", params{"title": "x", "project": "Tc7DABDNNMZvV4ZGB8tLDh"}},
		{"error_when", params{"title": "x", "when": "tdoay"}},
		{"error_deadline", params{"title": "x", "deadline": "not-a-date"}},
		{"error_reminder", params{"title": "x", "reminder": "25:00"}},
		{"error_tag_comma", params{"title": "x", "tags": []string{"a,b"}}},
		{"empty_title", params{"title": ""}},
	}
}

func addProjectRows() []goldenRow {
	return []goldenRow{
		{"title_only", params{"title": "Website"}},
		{"every_field", params{
			"title": "Website", "notes": "Q3 launch", "when": "2025-05-01", "deadline": "2025-06-30",
			"reminder": "08:15", "tags": []string{"Office"}, "area": "Area 2", "todos": []string{"Design", "Build"},
		}},
		{"when_someday", params{"title": "Garden", "when": "someday"}},
		{"when_evening", params{"title": "Garden", "when": "evening"}},
		{"error_when", params{"title": "x", "when": "nope"}},
		{"error_deadline", params{"title": "x", "deadline": "2025-13-01"}},
		{"error_area_not_found", params{"title": "x", "area": "zzznope"}},
	}
}

func completeRows() []goldenRow {
	return []goldenRow{
		{"todo_completed", params{"target": "To-Do in Today", "status": "completed"}},
		{"todo_canceled", params{"target": "To-Do in Today", "status": "canceled"}},
		{"todo_reopen", params{"target": "Completed To-Do in Today", "status": "incomplete"}},
		{"todo_uuid_prefix", params{"target": "QqhV", "status": "completed"}},
		{"repeating_instance", params{"target": "Repeating To-Do", "status": "completed"}},
		{"project_completed", params{"target": "Project in Today", "status": "completed"}},
		{"project_canceled", params{"target": "PgsWnDkzXRz6zvofTqtHqn", "status": "canceled"}},
		{"error_not_found", params{"target": "zzznope", "status": "completed"}},
		{"error_ambiguous", params{"target": "Project in", "status": "completed"}},
		{"error_trashed", params{"target": "A2oPvtt4dXoypeoLc8uYzY", "status": "completed"}},
		{"error_template", params{"target": "N1PJHsbjct4mb1bhcs7aHa", "status": "completed"}},
		{"rejected_status", params{"target": "To-Do in Today", "status": "done"}},
	}
}

func scheduleRows() []goldenRow {
	return []goldenRow{
		{"date", params{"target": "To-Do in Anytime", "when": "2025-05-01"}},
		{"date_reminder", params{"target": "To-Do in Anytime", "when": "2025-05-01", "reminder": "09:00"}},
		{"evening", params{"target": "To-Do in Anytime", "when": "evening"}},
		{"evening_reminder", params{"target": "To-Do in Anytime", "when": "evening", "reminder": "19:00"}},
		{"anytime", params{"target": "To-Do in Someday", "when": "anytime"}},
		{"someday", params{"target": "To-Do in Anytime", "when": "someday"}},
		{"project", params{"target": "Project in Area 1", "when": "2025-05-01"}},
		{"error_when", params{"target": "To-Do in Today", "when": "tdoay"}},
		{"error_reminder", params{"target": "To-Do in Today", "when": "2025-05-01", "reminder": "9am"}},
		{"error_template", params{"target": "N1PJHsbjct4mb1bhcs7aHa", "when": "2025-05-01"}},
		{"error_not_found", params{"target": "zzznope", "when": "2025-05-01"}},
	}
}

func moveRows() []goldenRow {
	return []goldenRow{
		{"todo_to_project", params{"target": "To-Do in Anytime", "to": "Project in Area 1"}},
		{"todo_to_area", params{"target": "To-Do in Anytime", "to": "Area 2"}},
		{"todo_to_project_uuid", params{"target": "5pUx6PESj3ctFYbgth1PXY", "to": "TCozQqXVbB2TJkXXXQj2H9"}},
		{"project_to_area", params{"target": "Project in Area 1", "to": "Area 2"}},
		{"error_project_into_project", params{"target": "Project in Area 1", "to": "Project in Today"}},
		{"error_to_inbox", params{"target": "To-Do in Today", "to": "inbox"}},
		{"error_to_heading", params{"target": "To-Do in Today", "to": "6QpDLSHZMRAUSAeZ9mNvgt"}},
		{"error_destination_not_found", params{"target": "To-Do in Today", "to": "zzznope"}},
		{"error_destination_ambiguous", params{"target": "To-Do in Today", "to": "Area"}},
		{"error_trashed", params{"target": "A2oPvtt4dXoypeoLc8uYzY", "to": "Area 1"}},
	}
}

func editRows() []goldenRow {
	const todo, checklist = "To-Do in Today", "3Eva4XFof6zWb9iSfYy4ej"
	return []goldenRow{
		{"title", params{"target": todo, "title": "New title"}},
		{"title_special_characters", params{"target": todo, "title": "A & B / C?"}},
		{"notes", params{"target": todo, "notes": "Replaced"}},
		{"prepend_notes", params{"target": todo, "prepend_notes": "first"}},
		{"append_notes", params{"target": todo, "append_notes": "more"}},
		{"clear_notes", params{"target": todo, "clear_notes": true}},
		{"deadline", params{"target": todo, "deadline": "2025-05-01"}},
		{"clear_deadline", params{"target": "To-Do in Heading", "clear_deadline": true}},
		{"reminder_keeps_day", params{"target": todo, "reminder": "09:30"}},
		{"tags", params{"target": todo, "tags": []string{"Home", "Office"}}},
		{"add_tags", params{"target": todo, "add_tags": []string{"Errand"}}},
		{"clear_tags", params{"target": todo, "clear_tags": true}},
		{"checklist", params{"target": checklist, "checklist": []string{"one", "two"}}},
		{"prepend_checklist", params{"target": checklist, "prepend_checklist": []string{"Keys"}}},
		{"append_checklist", params{"target": checklist, "append_checklist": []string{"Passport"}}},
		{"clear_checklist", params{"target": checklist, "clear_checklist": true}},
		{"several_fields", params{
			"target": todo, "title": "T", "append_notes": "n", "deadline": "2025-05-01",
			"add_tags": []string{"Home"}, "append_checklist": []string{"c"},
		}},
		{"project", params{"target": "Project in Area 1", "title": "Renamed", "append_notes": "x"}},
		{"error_nothing", params{"target": todo}},
		{"error_reminder_unscheduled", params{"target": "To-Do in Someday", "reminder": "09:00"}},
		{"error_checklist_on_project", params{"target": "Project in Area 1", "checklist": []string{"a"}}},
		{"error_deadline_and_clear", params{"target": todo, "deadline": "2025-05-01", "clear_deadline": true}},
		{"error_notes_and_clear", params{"target": todo, "notes": "a", "clear_notes": true}},
		{"error_deadline", params{"target": todo, "deadline": "nope"}},
		{"error_template", params{"target": "N1PJHsbjct4mb1bhcs7aHa", "title": "x"}},
		{"error_trashed", params{"target": "A2oPvtt4dXoypeoLc8uYzY", "title": "x"}},
	}
}
