# Lightscaper managed photo import

This packet implements the L3 managed-original publication owner. It consumes
already admitted, serial photo preparation outcomes; it adds no user interface
or product capability. Shared still decoding remains the image authority.

| Contract | Budget |
| --- | --- |
| Selected gesture | Shared admission: at most 64 files, 64 MiB per original, 512 MiB total; admitted before reading by the preparation owner |
| Publication working set | One normalized photo and original Blob reference at a time; selected-byte hashing reads at most 4 MiB per slice |
| Original dedupe | SHA-256 index pages of at most 64 rows, with exact length and atomic root admission before reuse |
| Durable import intent | One active import per catalog, at most 1 KiB of scalar JSON; no photo aggregate or filename inventory |
| Original mutations | At most 16 roots per transaction; ordinary publication uses one |
| Recovery working set | One indexed page of at most 64 scalar roots; promotion/release groups of at most 16 |
| Completion receipt | At most 64 scalar outcomes; failure text at most 2,048 characters |

Import and recovery acquire the existing shared project lock with a distinct
Lightscaper namespace. An authoritative browser Web Lock is required for this
cross-database publication operation. A busy catalog or an unavailable lock
does not open originals or begin publication. Closing or losing the writer
cancels admitted work; cancellation preserves the durable intent and any roots
for recovery under a subsequent writer.

The owner records its scalar intent, acquires provisional original custody,
publishes the photo through the catalog's revisioned transaction, and promotes
the root. Original dedupe reuses file bytes only; each photo keeps its authored
metadata, versions, and logical original identity. A publication error is
reconciled against the actual durable photo's immutable original and extracted
facts before any root is released; later authored edits remain intact. The
selected Blob's digest is independently verified before lookup, including
dedupe hits. A preexisting photo identity refuses before media publication.
Recovery promotes roots whose photo references match and releases only roots
whose photo is absent. A conflicting reference refuses recovery and preserves
custody. Release never deletes media or another owner's root.

The intent is retired only after all its roots have settled. An interruption
may leave a valid partial import and a protected provisional original; reopening
under a new writer settles that state before another import begins. No cleanup
infers abandonment from elapsed time or from an unlocked catalog-absence read.

## Restored-library interruption qualification

The restored import Close tests export a real V5 backup, restore it through the
private restore owner, and open the committed allocated library with the current
Session runtime. The current import uses the ordinary shared browser decoder and
the selected library's preset and disabled LUT resources. The allocated profile
stores original Blobs in IndexedDB; its qualification does not claim an OPFS
original write. The unchanged default donor uses the ordinary native worker path.

Chromium and Firefox observe mutation success and completed acknowledgement at
each of the six durable phases: intent, original, provisional custody, Photo,
permanent custody and intent retirement. The fixture forwards actual requests
and cancellation. It holds only delivery of an already settled owner outcome
to verify that Close joins admitted work before closing selected resources.

The expected ledger follows each owner's cancellation contract. Journal and
original transactions can finish after cancellation, leaving a recoverable
intent or an immutable unrooted body. Catalog and custody transactions abort
when their active signal is cancelled before completion. An import whose final
intent retirement has completed can return its already known receipt. Reopening
through the actual Session retires recoverable intent, releases staged roots for
an absent Photo, and promotes custody for a published Photo. A second reopen
checks idempotence. Full retained Photos, private content tokens, original bytes,
presets, LUT bodies and the default donor are compared throughout.

The strict Node tests separately qualify selected owner outcome joining with a
scoped bitmap/canvas platform fixture. They do not qualify native decoding or
native transaction timing. These bounded interruption tests do not establish
the complete L3 exit criteria or WebKit support.

## Default-library interruption qualification

The default import Close tests select the ordinary library through the current
Session runtime, preserving its schema-1 pointer and null allocation. Originals
use the actual synchronous OPFS worker. Three writer cuts observe successful
open, write and close acknowledgements; close covers synchronous flush and
file-handle close in one worker turn. Twelve further cuts observe mutation
success and completed acknowledgement at the six managed-import phases above.

Writer acknowledgements are forwarded immediately. Only delivery of the fully
settled original-write outcome is held, after actual cancellation and file
cleanup have drained. The fixture independently inspects the physical path,
length and digest, alongside immutable media metadata, private tokens, full
Photos, summary/query rows, memberships, index revisions and custody. Completed
metadata publication can retain an unrooted immutable OPFS original; successful
Photo publication must retain that original through recovery. Existing Photos,
saved process-2 presets and disabled LUT resources stay exact throughout.

These cases qualify completed ownership boundaries under Session Close. They do
not qualify cancellation during unresolved native acquisition or abrupt process
death before media publication. Both remain separate from this bounded packet.

## Writer acquisition cancellation

A cancelled synchronous writer open stays owned until the worker reports its
actual result or error. Cancellation forwards immediately, and a late successful
open joins writer-scoped removal before rejecting. An error response confirms
that the worker has finished acquisition and its cleanup. A request deadline cannot end that cancelled
ownership while the worker remains alive; cleanup likewise waits for its actual
acknowledgement. The first caller reason stays exact after successful cleanup.
At the client boundary, failed cleanup retains that reason as the cause of a
distinct aggregate error.

Controlled Node Worker and filesystem ports connect the actual client and worker
runtime, including a default Session import and Close. They hold file and access
acquisition, settled result delivery, and asynchronous removal across task turns
and request deadlines. They do not establish native browser acquisition timing.
Worker failure or explicit client termination retires pending requests as a
failure and does not prove physical file removal. Abrupt process death before
media publication remains a separate recovery requirement.

## Admitted writer reclamation

Once a writer has opened, its abort owns the actual worker reclamation through
file removal. Overlapping abort calls share the result of that attempt, and a
successful cleanup stays cached. After a failure, a later call can resume
cleanup under the same writer identity or its stored write receipt. A broker
deadline cannot settle the attempt while cleanup is pending. The synchronous
companion and asynchronous repository share one origin-wide Web Lock per
mutating path when Web Locks are available. The lock name includes the full
origin-private directory path, so equal directory names under different parents
stay independent. The lock refuses competing opens and removals and remains
held through physical cleanup or the close handoff. A successful close waits
for the owning operation to release the lock.
A cancelled close can still reclaim its own generation. If abort claims the
writer before the close result arrives, the close rejects and abort retains
custody of the staged file. A replacement admitted by the same worker invalidates
the old cleanup identity after successful truncation.
The worker retains local generation checks on runtimes without Web Locks.

Failed openings report whether native admission was refused or reclamation
finished. When a staging deadline expires, the owner joins the actual open
receipt and any late writer abort. Transport loss or failed reclamation keeps the
durable staging lease for recovery. A completed reclamation releases the lease
without issuing a new removal by pathname. Opening a writer probes for an
existing file while it owns the path. Only an opening that attempted to create
a new file can reclaim it on failure. Aborting an asynchronous replacement
before close preserves its prior committed file.

After acknowledged close, the pathname can be reused. The worker and stream
adapters store a per-write receipt in the private `.scape-opfs-write-receipts`
child directory. A staged rollback checks that receipt under the same mutation
lock it uses for removal. A newer write changes the receipt even when it
commits identical bytes, so a previous writer's rollback refuses it. Removal
reclaims the receipt alongside the file. The stored media bytes and paths
continue to use their existing formats.

Pathname deletion checks that the target is a file while it owns the mutation
lock. Exact worker deletion also verifies absence under that lock. Its reply
describes the removed generation even when a later writer reuses the path
before delivery. Without a verified reply, a caller can observe absence while
leaving the pathname untouched.

The orphan sweep sends an age cutoff with the removal request. The worker and
stream fallback check the current file's timestamp while holding the mutation
lock. A newer file can take the enumerated pathname before removal is admitted
and still be retained. Reachability checks read only index keys from IndexedDB.

The initial PCM inventory reads source generation tokens and paths through
their indexes. IndexedDB PCM and media chunk sweeps read keys first and load
a body when the age cutoff needs checking. Rows absent from the token index
are covered by the object store scan. The sweep checks staged and published
ownership in the transaction that can delete the chunk. PCM cleanup also checks
raw capture spool reservations in that transaction. Fallback media cleanup
checks encoded capture spools by token before deleting their chunks. Encoded OPFS appends reserve the
path in the analysis store before creating the file, allowing the sweep to
recognize a capture that began after its initial inventory.

The version 4 editor database migration indexes source tokens. Version 5
indexes encoded capture spool tokens and paths in the analysis store.
Version 6 indexes PCM chunk geometry. Memory mode uses it to select the
bodies needed for ordered copy-on-write reads and overlay flattening.
Speed mode uses paged value reads. Raw PCM tail cleanup uses geometry in
either mode. Geometry scans read values for pages with older rows absent
from the index. These migrations keep the existing media bytes. Namespace
inspection recognizes the exact version 2 through 6 layouts for restore
candidates and foreign retained paths.

Controlled Node ports exercise the actual client, worker runtime and Session
lifetime. The checks hold cleanup beyond the broker deadline, retain actual
removal failures, and prove that Session resource cleanup waits
for admitted reclamation. They do not establish native browser timing or recover
files left by abrupt process death.

## Durable OPFS staging and reopen

Whole-Blob original writes plan their exact OPFS path and persist a source-owned
staging lease and its paired native directory handle before creating the file.
Both records are inserted atomically; unsupported native identity or a genuine
directory-handle serialization refusal falls back to IndexedDB before creation.
Immutable media metadata is added and both staging records consumed in one native
transaction. Lost acknowledgement is reconciled
against the actual matching immutable record. A committed original remains
retained even when no Photo or catalog root has yet been published. Failed writes
release their lease after writer-owned reclamation or verified rollback. A write
refused during ownership admission releases its lease without touching the
competing path.

Selected media readiness owns bounded startup recovery, and Close joins that
work. Recovery requires an idle local writer owner and the global retention
registration Web Lock. It validates complete inventories of at most 64 databases,
64 retained owners per database and 64 path leases, with an overflow witness
before deleting any file. Native indexed references in every known media database
protect the same physical path, including references in a closed foreign database.
Known nonbinary catalogs are checked against their complete schema profile.
The persisted handle must identify the actual current directory through the
native `isSameEntry` intrinsic. Matching database or directory names cannot prove
historical physical identity. Missing, malformed, unbranded or other-directory
witnesses defer the whole bounded prefix, including legacy streamed writes.

Live or lockless owners, unsupported database enumeration, unknown schemas and
changed inventories defer recovery and retain the evidence. Neither lease expiry
nor an old maintenance generation proves abandonment. Recovery removes only an
exact, unreferenced leased path and then consumes only its unchanged lease and
maintenance-state receipt. It never sweeps an OPFS directory. Failed removal keeps
the lease and directory witness for a later readiness retry. Storage clear fences
publication but preserves those paired records atomically. It leaves interrupted
native staged files to startup recovery; malformed paired evidence aborts clear.
Exact worker removal waits for its actual
terminal response across broker deadlines; transport failure cannot certify
physical absence.

The strict Node qualification uses controlled persisted-state replay and actual
storage owners. The source writer is joined before its captured durable prefix is
replayed into another storage context. This qualifies the recovery contract;
native process-death timing is covered separately by the focused browser check
below.

The native crash check uses a new persistent Chromium or Firefox profile on Linux
at the actual Lightscaper origin. It imports a donor Photo and saves a separate
unrooted original through the real storage owners. The interrupted import reaches
the native worker's successful whole-Blob flush and close acknowledgement, then
holds only the continuation before immutable media metadata publication. A
read-only prefix inspection proves the exact original bytes, pending intent,
path lease and native directory witness are durable, while the current Photo,
media metadata and custody root are absent.

The test authenticates its browser through the test worker's process ancestry,
exact executable and native profile evidence, PID start identity and process-group
leadership before sending SIGKILL. It joins actual browser disconnection and the
absence of live native group members before reopening the same profile. No
Session cancellation or graceful browser close produces the interruption.
Another read-only inspection proves the prefix survived before startup recovery
runs. Actual runtime-three readiness then removes only the orphan, consumes its
lease and witness, and retires the import intent. The donor Photo, catalog
projections, original digest, content token and custody remain unchanged; the
committed unrooted original remains retained. A second process reopen verifies
idempotence. This qualifies that persistence boundary; it does not extend the
process-crash claim to every import or preview boundary.
