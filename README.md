# SchedLab — CPU Scheduling Simulator

A web app for exploring CPU scheduling. The scheduling engine, HTTP server, authentication and
real-process runner are written in **C++17** with no external libraries; the interface is plain
HTML/CSS/JavaScript served by the same binary.

**Live demo:** <https://fast-na-ana.github.io/schedlab/> — a static build that runs entirely in the
browser (see [Static build](#static-build-github-pages)). For the full app, including real-process
mode, run the C++ server locally.

## Run it

```bash
make            # builds build/schedlab
make run        # starts the server on http://127.0.0.1:8080
make test       # runs the engine's textbook test cases
```

Then open <http://127.0.0.1:8080>. Use **Explore with the demo account** for an account pre-loaded
with example scenarios, or create your own account.

Options: `./build/schedlab --port 9000 --host 127.0.0.1 --web web --data data`

Requirements: Linux, `g++` (C++17) and `make`. Real-process mode uses Linux-specific calls
(`sched_setaffinity`, `clock_getcpuclockid`), so it needs Linux.

## Features

| Screen | What it does |
| --- | --- |
| **Login / Sign-up** | Accounts with PBKDF2-SHA256 password hashing and HttpOnly session cookies. Demo account in one click. |
| **Dashboard** | Your stats, the current workload, every algorithm, classic preset workloads, recent scenarios. |
| **Process input** | Editable process table (name, arrival, burst, priority), presets, random workloads, JSON import/export, live validation, algorithm picker and per-algorithm options. |
| **Results** | Average waiting / turnaround / response time, CPU utilisation, throughput, context switches; static Gantt chart (CPU, per-process or MLFQ-queue view); per-process table with the formulas shown step by step; automatic insights. |
| **Gantt playback** | Animated, scrubbable playback with the CPU state, the ready queue(s) moving in real time, an event log and live process states. |
| **Compare** | Runs all seven algorithms on the same workload: winner, ranked bars per metric, a full metric table and every Gantt chart on one shared time axis. |
| **Real processes** | Runs the workload as real Linux child processes and measures them with `getrusage()` (see below). |
| **Saved scenarios** | Search, filter, sort, star, open, run, duplicate, rename, export and delete (with undo). |

Also: dark and light themes, synthesised sound effects (toggle in the sidebar), a ⌘K / Ctrl+K command
palette, keyboard shortcuts (press `?`) and layouts that work down to phone width.

## Algorithms

| Key | Algorithm | Preemptive |
| --- | --- | --- |
| `FCFS` | First Come, First Served | no |
| `SJF` | Shortest Job First | no |
| `SRTF` | Shortest Remaining Time First (preemptive SJF) | yes |
| `PRIORITY` | Priority scheduling | no |
| `PRIORITY_P` | Priority scheduling | yes |
| `RR` | Round Robin (configurable quantum) | yes |
| `MLFQ` | Multilevel Feedback Queue (2–5 queues, per-queue quantum, last queue FCFS or RR, optional priority boost) | yes |

Options shared by all algorithms: context-switch overhead (time units per switch). Priority
algorithms: "lower number = higher priority" or the reverse, and optional **aging**.

### Conventions (also documented in `src/scheduler.hpp`)

- The engine is a discrete-time simulator that advances one time unit at a time.
- Ties are broken by earlier arrival, then by the order in the process table.
- Round Robin: processes arriving at time *t* join the queue **before** a process whose quantum
  expires at *t* is put back.
- SRTF and preemptive priority preempt only on a strictly better candidate.
- A context switch is counted whenever the CPU moves to a different process than the one that ran
  last.
- MLFQ: new processes enter Q0; using a level's whole quantum demotes a process one level (time
  used at a level is kept across preemptions); a non-empty higher queue always preempts a lower
  one.
- Turnaround = completion − arrival · Waiting = turnaround − burst · Response = first run − arrival ·
  CPU utilisation = busy time ÷ makespan.

## Real-process mode (`src/realmode.cpp`)

1. **Fork and freeze.** `fork()` creates one child per process. Each child pins itself to a single
   CPU with `sched_setaffinity()`, calls `raise(SIGSTOP)`, and once resumed busy-loops until its own
   CPU clock (`CLOCK_PROCESS_CPUTIME_ID`) reaches *burst × unit* ms.
2. **Enforce mode.** SchedLab acts as a user-space scheduler. It replays the simulated Gantt chart:
   each slice is a `SIGCONT`, a timed wait, then a `SIGSTOP`.
3. **Native mode.** Each child is released at its arrival time and the Linux scheduler shares the
   core. Every child's CPU clock (`clock_getcpuclockid`) is sampled once per millisecond to
   reconstruct which process actually ran.
4. **Measure.** `wait4()` returns a `struct rusage` per child (user/system CPU time, voluntary and
   involuntary context switches, max RSS). `getrusage(RUSAGE_CHILDREN)` gives the totals.

The page shows the planned and measured timelines on the same millisecond axis.

## Static build (GitHub Pages)

GitHub Pages can only host static files, so `make pages` produces `dist/`, a build of the same UI
in which:

- schedules come from `web/js/engine/scheduler.js`, a JavaScript port of `src/scheduler.cpp`.
  `tests/compare_engines.mjs` runs hundreds of random workloads (every algorithm and option) through
  both engines and requires identical output, so the two can't drift apart;
- accounts and saved scenarios are stored in the browser's `localStorage` (`web/js/lib/local-api.js`
  implements the same API as the C++ server);
- real-process mode shows a run recorded with the native server (`web/samples/`), clearly labelled,
  because a web page cannot `fork()` processes.

`.github/workflows/pages.yml` builds the C++ server, runs both test suites and deploys `dist/` on
every push to `main`.

```bash
make pages                                              # build dist/
./build/schedlab --port 8099 --data /tmp/sl-test &     # then, to compare engines:
node tests/compare_engines.mjs http://127.0.0.1:8099
```

## Project layout

```
src/
  main.cpp         HTTP API routes, JSON conversion, auth/session handling
  scheduler.*      the scheduling engine (all 7 algorithms)
  realmode.*       fork / SIGSTOP / SIGCONT / wait4 / getrusage runner
  http.*           minimal HTTP/1.1 server on POSIX sockets
  json.hpp         JSON parser and serializer
  crypto.*         SHA-256, HMAC, PBKDF2, secure random
  store.*          JSON-file persistence (users, sessions, scenarios)
tests/
  test_scheduler.cpp   textbook cases (Silberschatz examples + classic exam questions)
  compare_engines.mjs  checks the JavaScript port against the C++ engine
web/
  index.html, css/app.css
  js/main.js       shell, router, shortcuts, command palette wiring
  js/state.js      app state, drafts, API calls
  js/pages/*       one module per screen
  js/engine/*      JavaScript port of the engine (static build only)
  samples/         recorded real-process runs (static build only)
  js/components/*  Gantt chart, command palette
  js/lib/*         UI kit (toasts, modals, menus…), sound engine, icons, helpers
data/              created at runtime (users.json, sessions.json, scenarios.json)
```

## API

All endpoints use JSON. Everything except `auth/*`, `me` and `system` requires a session cookie.

| Method | Path | Body / notes |
| --- | --- | --- |
| POST | `/api/auth/signup` | `{name, email, password}` |
| POST | `/api/auth/login` | `{email, password}` |
| POST | `/api/auth/demo` | signs in the demo account |
| POST | `/api/auth/logout` | |
| GET / PATCH | `/api/me` | current user (`null` when signed out) / `{name}` |
| POST | `/api/simulate` | `{processes:[{id,arrival,burst,priority}], config:{algorithm, quantum, contextSwitch, priorityOrder, aging, mlfq:{quanta, boost}}}` → slices, events, per-tick snapshots, metrics |
| POST | `/api/compare` | same body → results for all algorithms |
| POST | `/api/real` | same body + `{unitMs, mode: "enforce" \| "native"}` |
| GET | `/api/system` | kernel, CPU model, cores |
| GET / POST | `/api/scenarios` | list / create |
| PUT / DELETE | `/api/scenarios/:id` | update (incl. `{starred}`) / delete |
