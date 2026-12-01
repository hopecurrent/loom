These hooks enforce the org's rules; the rules live in the spec, not here.

- `commit-msg`, `staged-checks.sh`, `fix-with-test.sh`, `pre-commit`: copied from
  the org's setup, which keeps the tested copy. If they change, they change
  there and every repo installs the new one.
- The prose check is `spec/vale/prose-check.sh`, run from the spec beside this
  checkout. It is a pointer, not a copy of the rules.
- The rules behind them are `spec/WORKING.md` (`W-` and `G-` families) and
  `spec/docs/09-technical-writing-standards.md`. This repository states none of
  them again.
