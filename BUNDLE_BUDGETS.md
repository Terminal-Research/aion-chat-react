# Bundle budgets

The release baseline was measured from the minified Vite library output on
2026-09-03 and remeasured after adding remote context-directory adapters. The
profile entry and stylesheet allowance were added with the lazy identity
profile on 2026-09-10. The profile baseline was remeasured after restoring its
Catalog presentation and copy controls later that day.
The conversation subscription/store/thread-feedback baseline was measured on
2026-09-12. Its core entry is approximately 91 kB raw / 24.4 kB gzip, including relative
imports; Zustand remains an external direct dependency rather than a bundled
second copy. The updated allowances below cover this explicit feature growth.
Budgets retain practical headroom so ordinary maintenance does not fail on
byte-level noise while material growth requires an explicit review.

| Entry | Baseline raw | Baseline gzip | Raw budget | Gzip budget |
| --- | ---: | ---: | ---: | ---: |
| Core `dist/index.js` | 129.9 kB | 35.3 kB | 128 KiB | 35 KiB |
| Profile `dist/profile.js` | 15.1 kB | 5.2 kB | 18 KiB | 6 KiB |
| Direct A2A `dist/a2a/direct.js` | 32.5 kB | 10.4 kB | 33 KiB | 11 KiB |
| Apollo `dist/graphql/apollo.js` | 42.0 kB | 13.3 kB | 42 KiB | 13.25 KiB |
| Standalone GraphQL | 43.5 kB | 13.9 kB | 44 KiB | 14 KiB |
| Testing `dist/testing.js` | 1.3 kB | 0.7 kB | 2 KiB | 1 KiB |
| Uploads `dist/uploads.js` | 5.2 kB | 2.0 kB | 8 KiB | 3 KiB |
| Browser storage `dist/storage/browser.js` | 9.8 kB | 3.2 kB | 16 KiB | 5 KiB |
| Styles `dist/styles.css` | 35.6 kB | 5.7 kB | 36 KiB | 6 KiB |

On 2026-12-03 the core entry measured 120,913 raw bytes and 32,676 gzip bytes. It includes the restored
transcript, its task details, and per-turn reconciliation for live replies.

On 2026-12-04, failed first-send recovery and manual retry increased the core
from 124,388 to 127,556 raw bytes and from 33,657 to 34,432 gzip bytes.

The core entry includes the default message, activity, Markdown, motion,
conversation storage, and workspace navigation. The profile view is loaded
only when opened. Direct A2A, Apollo, standalone GraphQL, browser storage, and
Files uploads remain isolated where their host dependencies or browser APIs
are optional. Each budget includes an entry's transitive relative JavaScript
imports, so shared normalization code is counted wherever a consumer needs it.
Run
`npm run package:check` after `npm run build` to enforce these limits, inspect
root import boundaries, pack the npm artifact, install it into a temporary
React 19.2 consumer, and verify exports, notices, and React deduplication.

The 2026-09-29 welcome feature remeasurement includes selected-route Agent Card
discovery, the explicit new-thread unary lifecycle, independent welcome/user
response merging, and persisted trigger visibility. Core measured 103,132 raw /
27,873 gzip bytes; Apollo 38,091 / 11,966; standalone 41,183 / 13,033. Only these
three allowances increased. Transport dependencies remain outside core and no
new runtime dependency was added.

The 2026-09-29 inline image preview remeasurement includes ordered image file
parts, expansion through the existing dialog, and delayed-image scroll
handling. Core measured 106,597 raw / 28,832 gzip bytes, an increase of 1,145 /
283 bytes over the preceding thread-selection build. Only the core allowance
increased; no runtime dependency was added and the other entry budgets remain
unchanged.

The 2026-09-29 link-preview remeasurement includes completed-response Markdown
link discovery, compact horizontally scrolling cards, provider-frame media dialogs, and optional Apollo and
standalone metadata sources. Core measured 112,841 raw / 30,532 gzip bytes, a
6,244 / 1,700 byte increase over inline images. Apollo measured 41,191 / 13,103;
standalone measured 43,523 / 13,898. The allowances above cover those additions.
`unified` and `remark-parse` are now direct external dependencies, sharing the
parser versions already used by `react-markdown`; no second parser is bundled.

The 2026-09-30 batch-preview remeasurement includes the additional multi-URL
GraphQL operation and shared cancellation handling for single and batch reads.
Apollo measured 42,017 raw / 13,329 gzip bytes, 226 gzip bytes above the previous
preview baseline. Its gzip allowance increases by 256 bytes to retain headroom;
all other budgets remain unchanged. Removing provider-frame dialogs reduced core
to 111,155 raw / 30,085 gzip bytes. No runtime dependency was added.

The 2026-09-30 reply-space remeasurement includes transient response spacing,
layout observation, and safe removal after upward scrolling. Core measured
113,730 raw / 30,819 gzip bytes, a 2,575 / 734 byte increase. Existing budgets
cover the change, and no runtime dependency was added.

The 2026-09-30 anonymous-session remeasurement adds the opt-in credential
lifecycle, host-storage adapter contract, renewal/backoff, and identity-change
cancellation to the direct entry. It measures 32,534 raw / 10,404 gzip bytes.
The React notice boundary measures 115,075 raw / 31,266 gzip bytes in core,
requiring 1 KiB more raw allowance (gzip is unchanged). No transport code enters
core and no dependency is added; all other entry budgets remain unchanged.


The 2026-11-19 response-completion remeasurement separates task status from
request completion and keeps final snapshots readable until response closure.
Core measures 117,308 raw / 31,835 gzip bytes, a 630 / 112 byte increase over
an isolated build of `ce036bb` (116,678 / 31,723). That unchanged baseline
already exceeded the old raw allowance. Only core's allowance increases;
Direct A2A decreases by 308 / 79 bytes and both GraphQL entries decrease by
263 / 62 bytes. No runtime dependency is added and transport code stays out
of core.

The 2026-12-03 controlled thread selection change adds 2,167 raw bytes and
545 gzip bytes to core. With the same build toolchain, `a8c7e95` measured
118,290 raw and 32,093 gzip bytes. Core now measures 120,457 raw and 32,638
gzip bytes, including its relative imports.

The combined URL-selected thread and task-history paging release measures
125,392 raw bytes and 33,808 gzip bytes for the core entry. The core reducer
combines pages that the transport already decoded. The direct A2A and GraphQL
entries retain ownership of protocol decoding.

The 2026-12-13 embedded image preview increases core by 747 raw bytes and
329 gzip bytes. With the same toolchain, `6bbb1ad` measured 129,190 raw
and 34,948 gzip bytes, already above both previous limits. Core now measures
129,937 raw and 35,277 gzip bytes. Only the core allowance changes. All
other entries have the same size and there are no new dependencies.
