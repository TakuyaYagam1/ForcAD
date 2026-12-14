# Expanded Go layout

From `backend/`, check all repository Go files with:

```sh
make style-check
```

The Make target checks backend code, tests, Go fixtures and generated files. The standalone Skills service ships without this tool, so its generated output is checked separately with `make -C ../example_game_service/service generate-check`. The recursive formatter skips symlinks, hidden directories, and directories named `docker_volumes`, `node_modules`, `vendor`, or `reports`.

The formatter first normalizes source with `gofmt`, then expands the repository layout:

- Top-level Go declarations have one blank line between them. Doc comments and directives stay attached; groups inside `import`, `const`, `var` and `type` blocks keep their own layout.
- Block statements, switch and select case bodies, struct and interface fields, and keyed literal entries use separate lines. Multiline keyed literals have a trailing comma.
- Function parameter lists stay on one line through three parameters and become multiline at four. Grouped names count separately; receivers, results, and type parameters do not count.
- Empty types and literals stay compact unless they contain comments. Required comments and nested type layouts are preserved.
- Control headers retain required semicolons, `} else {` remains valid, and `//nolint` directives stay attached to the statement they cover.

The formatter uses parsed Go syntax, not comments or string contents, to locate edits. It rejects parse errors or a changed syntax tree and does not rewrite that file. `--fix` writes changed files; inspect the result before keeping it.

## Makefile integration

From `backend/`, `make fmt` runs `golangci-lint fmt` for backend Go packages,
then applies expanded layout and block spacing to backend Go only. It applies
base layout to other repository entries with GNU `find`; symlinks are skipped.
`make fmt-check` checks these codestyle rules and the golangci-lint formatter
output. `make style-check` is the non-writing codestyle gate.

By default, local `make lint` and `make lint-go` apply
`--fix --space-blocks .` within `backend/`, then check base layout outside it.
With `CI=true` or `LINT_FORMAT=0`, they check backend block spacing without
writing and check the same outside-backend layout. Use
`make lint LINT_FORMAT=0` for the non-writing gate locally.

For more space inside functions, run
`go run ./tools/codestyle --fix --space-blocks <file-or-directory>`. Use
`--check --space-blocks` to verify the same layout without rewriting files.
This inserts a blank line between sibling statements around control flow, `go`,
`defer`, function assignments, and declaration groups. Adjacent declarations of
the same kind and consecutive `defer`s stay together, and `} else {` stays on
one line. The extra block spacing only applies to handwritten Go.

`--check-errors .` checks handwritten production Go error constructors. Runtime `fmt.Errorf` messages must start with `"%s - "` and pass a visible, nonempty local `const location` as the first substitution. Helpers may accept `location string`; package-level `errors.New` sentinels remain valid. Tests, generated files, and integration fixtures are excluded. The check does not rewrite messages; `make error-check` runs it, and `lint-go` includes it.

Exit status is `0` for success, `1` for a check violation, and `2` for a usage, parse, or filesystem error.
