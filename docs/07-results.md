# Results Summary

*Status after the engineering documents were completed. Results of the classroom demo are added at the end of this
file (section 8) after the demo.*

## 1. What was asked and what was built

The assignment is a design challenge: design an end-to-end web tool for teaching in class, and show a working
demo. The five requested features were built as one installable web app (PWA) for phones and a lecturer screen.

| # | Feature | State | Notes |
|---|---|---|---|
| 1 | Attendance and spreadsheet | Built | Location-verified check-in, manual marking, statistics, Excel export with a summary sheet and a sheet per session. Photo-based head count is not built |
| 2 | Comments and suggestions | Built | Feed with votes, anonymity towards classmates, lecturer replies, projector view |
| 3 | Polls | Built | Four poll types, live results, projector view |
| 4 | Lesson summary | Built | The lecturer uploads a recording or a transcript. Local transcription and a local model write a draft; the lecturer edits and publishes. Pulling recordings from Zoom or Meet is not built |
| 5 | Homework review | Built | PDF or ZIP submissions, or a link to a public GitHub repository, review per criterion, practice reviews, grading, similarity check, anonymous comparison with the class |

Also built: accounts and roles, courses with a roster file, schedules, push notifications, join with a QR code,
demo mode.

## 2. Documents

| Document | Content |
|---|---|
| [Statement of Work](01-sow.md) | Scope, deliverables, milestones, risks |
| [SRS](02-srs.md) | Numbered requirements with priorities and traceability |
| [Use cases](03-use-cases.md) | Actors, user stories, main flows |
| [Components](04-components.md) | Architecture, components, interfaces |
| [Class and sequence diagrams](05-design.md) | Domain model, services, 7 sequence diagrams |
| [Testing strategy](06-testing-strategy.md) | Levels, tests by class, requirements to tests, manual plan |

## 3. Testing

- About 226 automated test cases in 25 files cover the attendance rules, the access rules of the routes, the
  roster, polls, posts, the schedule, the export, summaries and homework review. The language model is replaced by
  a fake in these tests. Run them with `npm test`.
- Real devices, a real GPS and the real local model are covered by the manual plan in
  [the testing strategy](06-testing-strategy.md#6-manual-test-plan-devices-and-real-ai). They are recorded after
  the demo.

## 4. What worked well

- One server with shared attendance rules (`shared/`) used by both the client and the server, so the check and
  the message to the student always agree.
- Putting the model behind one interface (`LlmClient`) made the AI features testable and replaceable.
- The background job queue keeps long AI work from blocking the app, and jobs resume after a restart.
- Running everything locally keeps the cost at zero and keeps recordings and student work on the lecturer's
  machine.

## 5. Problems and decisions

| Problem | Decision |
|---|---|
| Indoor GPS is imprecise | Both accuracy circles count in the student's favour; the lecturer can mark students manually |
| Location needs HTTPS and a phone cannot reach a local server | An HTTPS tunnel (Tailscale Funnel), described in [PHONE_TESTING.md](PHONE_TESTING.md) |
| Model arithmetic is not reliable | Points are computed from verdicts by the code, not by the model; the lecturer sets the final grade |
| Students must not see each other's work | The class comparison uses only anonymous review summaries and needs at least 5 students |

## 6. Known limits of the local AI

These limits come from using a small local model (`aya-expanse:8b`) and local speech recognition. They are not
yet measured, and the measurements are added after the demo (see the manual tests M6 and M7).

- **Quality in Hebrew and in code.** A model of this size can miss details, repeat itself or give shallow
  feedback, especially on long submissions. The review is a draft for the lecturer, not a grade: the lecturer
  always sets the final grade.
- **Transcription errors.** Names, technical terms and mixed Hebrew and English are the most likely mistakes.
  The summary inherits them, so it is shown to the lecturer to edit before students see it.
- **Speed.** Everything runs on one laptop, one job at a time. A long recording or many submissions take minutes,
  and the app shows the progress.
- **Single machine.** The server, the database and the models run on the lecturer's computer, so the demo needs
  that computer on, the models loaded and the tunnel running.
- **Backup for the demo.** Prepare a finished summary and finished reviews before the class and keep demo mode
  available, so the demo does not depend on the model finishing in time.

## 7. Other limits and future work

- Photo-based head count is not built; attendance is verified by location and by manual marking.
- Homework is submitted as a PDF or ZIP file, or as a link to a public GitHub repository (the server downloads a snapshot and treats it like a ZIP). Private repositories are not supported.
- No recording import from Zoom or Meet (recordings are uploaded).
- No hosted deployment yet; a move to cloud hosting is planned.
- The client has no automated tests.

## 8. Demo results

_To be added after the class demo: date, what was shown, what worked, what failed, and what the class thought._
