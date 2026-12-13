package backup

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

func TestParseRowRestoresFlagEpoch(t *testing.T) {
	fields := []pgconn.FieldDescription{{
		Name:        "flag_epoch",
		DataTypeOID: pgtype.Int8OID,
	}}
	values := make([]any, 1)

	for raw, want := range map[string]int64{
		`{"flag_epoch":3}`: 3,
		`{}`:               0,
	} {
		got, err := parseRow([]byte(raw), fields, values)

		if err != nil || got[0] != want {
			t.Fatalf("parseRow(%s) = %v, %v; want epoch %d", raw, got, err, want)
		}
	}
}

func TestParseRowAllowsMissingLegacyNullableColumns(t *testing.T) {
	fields := []pgconn.FieldDescription{
		{
			Name:        "current_round_time",
			DataTypeOID: pgtype.Int4OID,
		},
		{
			Name:        "applied_round",
			DataTypeOID: pgtype.Int4OID,
		},
		{
			Name:        "recovery_snapshot",
			DataTypeOID: pgtype.JSONBOID,
		},
		{
			Name:        "name",
			DataTypeOID: pgtype.TextOID,
		},
	}

	for _, tc := range []struct {
		name string
		data string
		want []any
	}{
		{
			name: "all checkpoint fields",
			data: `{"current_round_time":90,"applied_round":4,"recovery_snapshot":{"checkpoint":"saved"},"name":"team"}`,
			want: []any{int32(90), int32(4), json.RawMessage(`{"checkpoint":"saved"}`), "team"},
		},
		{
			name: "legacy archive omits nullable fields",
			data: `{"name":"team"}`,
			want: []any{nil, nil, nil, "team"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseRow([]byte(tc.data), fields, make([]any, len(fields)))

			if err != nil {
				t.Fatalf("parseRow: %v", err)
			}

			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("parseRow = %#v, want %#v", got, tc.want)
			}
		})
	}
}

func TestParseRowRejectsMissingRequiredAndUnknownColumns(t *testing.T) {
	fields := []pgconn.FieldDescription{
		{
			Name:        "current_round_time",
			DataTypeOID: pgtype.Int4OID,
		},
		{
			Name:        "applied_round",
			DataTypeOID: pgtype.Int4OID,
		},
		{
			Name:        "recovery_snapshot",
			DataTypeOID: pgtype.JSONBOID,
		},
		{
			Name:        "name",
			DataTypeOID: pgtype.TextOID,
		},
	}

	for _, tc := range []struct {
		name string
		data string
	}{
		{
			name: "missing unrelated required column",
			data: `{"applied_round":4}`,
		},
		{
			name: "unknown column despite legacy omissions",
			data: `{"name":"team","legacy_extra":true}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := parseRow([]byte(tc.data), fields, make([]any, len(fields))); err == nil {
				t.Fatal("parseRow succeeded for a row that does not match the schema")
			}
		})
	}
}
