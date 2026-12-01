# Specs

The normative layer. Each file says what one part must do, in requirements with
ids. The summary of each is informative; the requirements are not.

| spec | answers |
|---|---|
| `01-jobs.md` | what a unit of work is, and every state it may be in |
| `02-leases.md` | who holds a job, and when their writes stop counting |
| `03-isolation.md` | how ten workers share one repository without corrupting it |
| `04-gate.md` | why the merged tree is the only tree that counts |
| `05-protocol.md` | the wire, and the seam the caller speaks across |

A change to behaviour updates the spec first. A requirement added without a test
that can fail is a wish, not a requirement.
