# Ground segment architecture

Apogee-VV is a local engineering demonstrator for **synthetic** static-fire data. The simulator is the only command target. No hardware drivers, flight control path or real-time safety certification are provided. The terms _redline_, _qualification_ and _interlock_ describe software behavior in this model.

## Data and authority boundaries

```mermaid
flowchart TD
  Browser["Mission Control<br/>React · uPlot · P&ID"] <-->|HTTP + WebSocket| Web["Nginx · 8080"]
  Web <-->|API + WS proxy| Core
  CSV["Recorded CSV"] -->|multipart| Web
  subgraph Bench["Isolated bench network"]
    Sim["HIL simulator<br/>discrete synthetic plant"]
    Core["Telemetry Core<br/>Fastify · FSM · watchdog"]
    Sim <-->|UDP 5500 · HTTP 4100| Core
  end
  subgraph Storage["Data network"]
    PG[("PostgreSQL 16<br/>TimescaleDB")]
  end
  Core <-->|batches and queries| PG
  Core -->|completed run| VV["V&V engine<br/>YAML · SHA-256 · PDFKit"]
  VV <-->|raw evidence + verdict| PG
  classDef service fill:#10273a,stroke:#38bdf8,color:#f0f9ff
  classDef evidence fill:#20203b,stroke:#a78bfa,color:#f5f3ff
  class Core,Sim,Web,Browser service
  class PG,VV,CSV evidence
```

The simulator sends UDP frames to the core on port 5500. It accepts internal HTTP commands on port 4100 and has no database credentials or network route to storage. Only the core owns the command state. The V&V engine runs inside the core process and shares its database pool. Client labels identify operators for local audit. They provide no authentication. Host access is restricted to loopback by default. Keep the environment on a trusted workstation.

## Acquisition lifecycle

1. Idle telemetry supplies bus and link evidence before a run. At run start the core binds one UUT, firmware revision, bench and specification digest to a new run. Only one live stream is admitted because the 68-byte format has no run identifier.
2. Validate length, sync, version and CRC before accepting data. Reject invalid channel values, stale or duplicate sequence numbers. Evaluate active redlines before any SQL write or WebSocket batching. Use elapsed microseconds for sample time and a monotonic clock for link age.
3. Flush at 500 frames or 150 ms. Coalesce WebSocket frames for 50 ms, bypass the queue for critical events, and bound slow clients. Drain writes before publishing a final frame count.
4. Offline imports use a streaming parser and PostgreSQL COPY inside a single transaction. Source line diagnostics survive rollback. A malformed file cannot leave a partial run in the archive.
5. The same qualification pipeline consumes committed evidence from either source. Raw frames drive all decisions. The envelope is a visualization product only.

## State ownership

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> PRE_CHECK : fresh UDP and bus voltage
  PRE_CHECK --> PRESSURIZING : cold nozzle and clean link
  PRESSURIZING --> ARMED : both tank bands sustained
  ARMED --> IGNITION : interlocks and single-use token
  IGNITION --> COOLDOWN : cutoff
  COOLDOWN --> SAFE : residual pressure and temperature low
  SAFE --> IDLE : reset
  PRE_CHECK --> ABORTED : abort or loss of signal
  PRESSURIZING --> ABORTED : abort or loss of signal
  ARMED --> ABORTED : abort or protection
  IGNITION --> ABORTED : abort or protection
  COOLDOWN --> ABORTED : abort
  ABORTED --> COOLDOWN : purge and cool
```

The nominal sequence requests the same gated transitions as an operator. An abort invalidates pending commands and timers. A failed control acknowledgement is observable in the audit. The abort decision must never wait for an operator, a database round trip or an acknowledgement.

## Historical analysis

The time origin is explicit. Stored annotations use run-relative milliseconds. Requirement windows are tied to ignition when available. The query service translates display coordinates to absolute instants and projects output back to the requested axis. For comparisons each run uses its own ignition epoch. The browser requests raw samples only at a suitable zoom, draws average curves inside min–max bands and obtains actual state and valve values for replay.

## Deployment and failure containment

The default host endpoints are `127.0.0.1:8080` for the UI origin, `127.0.0.1:4000` for the direct HTTP and WebSocket API, `127.0.0.1:5500/udp` for acquisition and `127.0.0.1:55432` for the database. Change `UI_PORT`, `API_PORT`, `UDP_PORT` or `DB_PORT` to resolve host conflicts. The UI reverse proxy forwards `/api/` and `/ws`. The simulator command service has no host port.

The initial schema is additive and idempotent. Verify database readiness, apply SQL, then bring up dependent processes. A failed migration must prevent API startup. Preserve the PostgreSQL volume during upgrades. Back up the database before schema changes. The station is intentionally single-writer. Scheduling delays, a stalled process, UDP spoofing on a trusted link and loss of power remain outside software protection guarantees.
