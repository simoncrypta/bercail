// What Herdr shows of a worktree: its space, and which terminals end with it. cleanup
// looks before it changes anything, and again before each kill, the removal and the close.
import { Effect, Schema } from "effect";
import { hc, hcQuiet, herdr, herdrQuiet, resolved } from "./herdr.ts";
import { isJsonObject, jsonOf, nullable } from "./json.ts";
import { Paths, Processes } from "./platform/capabilities.ts";
import { bounded } from "./runtime.ts";

// hc or the Herdr app did not answer, or not in full: never taken for an empty answer.
export class Unread extends Schema.TaggedError<Unread>()("Unread", { message: Schema.String }) {}
export class TwoSpaces extends Schema.TaggedError<TwoSpaces>()("TwoSpaces", {}) {}

type Ran = { readonly exitCode: number; readonly stdout: string };

// RAN's JSON as SCHEMA has it, or WHY it could not be read.
const answer =
  <S extends Schema.Decoder<unknown>>(schema: S, why: string) =>
  (ran: Ran): Effect.Effect<S["Type"], Unread> =>
    (ran.exitCode === 0 ? jsonOf(ran.stdout) : Effect.undefined).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(() => new Unread({ message: why })),
    );

const Space = Schema.Struct({
  id: Schema.String,
  folder: nullable(Schema.String),
  machine: nullable(Schema.String),
  // A pane that shows a Herdr mod has no terminal.
  tabs: nullable(
    Schema.Array(
      Schema.Struct({ terminals: nullable(Schema.Array(Schema.Struct({ terminal: nullable(Schema.String) }))) }),
    ),
  ),
});
type Window = ReadonlyArray<typeof Space.Type>;

const windowSpaces = herdr(["ls"]).pipe(
  Effect.flatMap(answer(Schema.Struct({ spaces: Schema.Array(Space) }), "herdr-app could not list its spaces")),
  Effect.map(({ spaces }) => spaces),
);

const shellsOf = (window: Window | undefined, space: string) =>
  (window ?? [])
    .filter(({ id }) => id === space)
    .flatMap(({ tabs }) => tabs ?? [])
    .flatMap(({ terminals: panes }) => (panes ?? []).flatMap(({ terminal }) => terminal || []));

const Listed = Schema.Struct({ terminals: Schema.Array(Schema.Unknown) });
const Row = Schema.Struct({ address: Schema.String, state: Schema.String, cwd: nullable(Schema.String) });

const listed = hc(["ls", "--json"]).pipe(
  Effect.flatMap(answer(Listed, "hc did not list its terminals")),
  Effect.flatMap(({ terminals }) =>
    Schema.decodeUnknownEffect(Schema.Array(Row))(terminals).pipe(
      Effect.mapError(() => new Unread({ message: "hc listed a terminal without its address or state" })),
    ),
  ),
  Effect.map((rows) => rows.filter(({ state }) => state === "live")),
);

const Detail = Schema.Struct({
  address: Schema.String,
  state: nullable(Schema.String),
  parent: nullable(Schema.String),
  die_with_parent: nullable(Schema.Boolean),
  pid: nullable(Schema.Number),
  created_ms: nullable(Schema.Number),
  status: nullable(Schema.Struct({ state: nullable(Schema.String) })),
  labels: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
});

const unreadTerminal = (address: string) => `hc could not read terminal ${address}`;

// Terminal ADDRESS, or none when hc no longer knows it (exit 3): it has ended.
const detail = (address: string) =>
  Effect.flatMap(hcQuiet(["get", address, "--json"]), (ran) =>
    ran.exitCode === 3 ? Effect.undefined : answer(Detail, unreadTerminal(address))(ran),
  );

// The space of worktree WT on this machine, or "". From the window's list (a space another
// machine shows may sit on the same path), else from hc: the space of a kept Shell or a
// desk there. SILENT is the reason given when hc did not list its terminals.
const spaceOf = (wt: string, window: Window | undefined, silent: string) =>
  Effect.gen(function* () {
    const ids = new Set(
      (window ?? []).filter((s) => s.folder === wt && (s.machine ?? null) === null).map(({ id }) => id),
    );
    const rows = window ? [] : yield* Effect.mapError(listed, () => new Unread({ message: silent }));
    for (const { address, cwd } of rows) {
      if (!cwd || (yield* resolved(cwd)) !== wt) {
        continue;
      }
      const labels = (yield* detail(address))?.labels ?? {};
      const isShell = typeof labels["bercail.space_name"] === "string";
      const isDesk = labels["bercail.role"] === "agent";
      const id = isShell ? labels["herdr.space"] : isDesk ? labels["bercail.space"] : null;
      if (typeof id === "string") {
        ids.add(id);
      }
    }
    return ids.size > 1 ? yield* new TwoSpaces() : ([...ids][0] ?? "");
  }).pipe(
    Effect.catchTag("Unread", ({ message }) =>
      Effect.fail(new Unread({ message: `could not tell which Herdr space is on ${wt}: ${message}` })),
    ),
  );

const Terminal = Schema.Struct({
  address: Schema.String,
  parent: Schema.NullOr(Schema.String),
  live: Schema.Boolean,
  dies: Schema.Boolean,
  pid: Schema.NullOr(Schema.Number),
  start: Schema.NullOr(Schema.Number),
  status: Schema.String,
  role: Schema.NullOr(Schema.String),
  // Its bercail.space and herdr.space.
  bs: Schema.NullOr(Schema.String),
  hs: Schema.NullOr(Schema.String),
});
type Terminal = typeof Terminal.Type;

// What cleanup checks of terminal ADDRESS, from GOT; ended when hc no longer knows it.
const terminalOf = (address: string, got: typeof Detail.Type | undefined): Terminal => ({
  address,
  parent: got?.parent ?? null,
  live: got?.state === "live",
  dies: got?.die_with_parent === true,
  pid: got?.pid ?? null,
  start: got?.created_ms ?? null,
  status: got?.status ? (got.status.state ?? "unknown") : "none",
  role: got?.labels["bercail.role"] ?? null,
  bs: got?.labels["bercail.space"] ?? null,
  hs: got?.labels["herdr.space"] ?? null,
});

// Another machine's address is <machine>/<id>.
const isLocal = (address: string) => !address.includes("/");

// Pi can be working before hc shows it. Only this desk's live process can say so.
const deskWorking = (t: Terminal) =>
  Effect.gen(function* () {
    if (!t.live || t.role !== "agent" || t.pid === null || isBusy(t.status)) {
      return false;
    }
    const paths = yield* Paths;
    const bytes = yield* bounded(`${paths.bstackState ?? paths.state}/runtime/${t.pid}.json`);
    const report = bytes && (yield* jsonOf(bytes.toString()));
    if (!isJsonObject(report) || report.desk !== t.address || report.pid !== t.pid || report.idle !== false) {
      return false;
    }
    const ticks = yield* (yield* Processes).startTicks(t.pid).pipe(Effect.orElseSucceed(() => undefined));
    return !!ticks && report.start_ticks === ticks;
  });

// Every live terminal on this machine, those NAMED, and the finished ancestors of both.
const terminals = (named: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const all = new Map<string, Terminal>();
    let more = [...(yield* listed).map(({ address }) => address).filter(isLocal), ...named];
    while (more.length) {
      for (const address of new Set(more)) {
        const got = yield* detail(address);
        const t = terminalOf(address, got);
        const isWhole = t.live ? Number.isInteger(t.pid) && Number(t.pid) >= 1 : got?.state === "finished";
        if (got && !(isWhole && got.address === address)) {
          return yield* new Unread({ message: unreadTerminal(address) });
        }
        all.set(address, (yield* deskWorking(t)) ? { ...t, status: "working" } : t);
      }
      // A finished parent still links what it started to the tree.
      more = [...all.values()].flatMap(({ parent }) =>
        parent !== null && !all.has(parent) && isLocal(parent) ? [parent] : [],
      );
    }
    return [...all.values()];
  });

// The owner tree of SPACE among ALL. end is what cleanup ends: the space's desk, its
// siblings, with no window its kept Shell, and every terminal they started, each parent
// before what it started, so no child's end wakes a terminal still to end. WAS is an
// earlier look's end: its ended members, and ended terminals the space labels, still link
// what they started. close is what closing the space ends: the window's SHELLS and what
// dies with them. A terminal labelled for another space is never taken: problems names one
// it would end, a member with another space's label, and two desks.
const treeOf = (
  all: ReadonlyArray<Terminal>,
  space: string,
  hasWindow: boolean,
  shells: ReadonlyArray<string>,
  was: ReadonlyArray<string>,
) => {
  const by = new Map(all.map((t) => [t.address, t]));
  const isLive = (address: string) => by.get(address)?.live === true;
  const isMine = (t: Terminal) => [t.bs, t.hs].every((id) => id === null || id === space);
  const startedIn = (t: Terminal, set: ReadonlySet<string>) => t.parent !== null && set.has(t.parent);
  // FROM and what it started, that FOLLOWS picks.
  const grow = (from: ReadonlyArray<string>, follows: (t: Terminal) => boolean) => {
    const set = new Set(from);
    for (let size = -1; size !== set.size;) {
      size = set.size;
      for (const t of all.filter((one) => startedIn(one, set) && isMine(one) && follows(one))) {
        set.add(t.address);
      }
    }
    return set;
  };
  const own = all.filter((t) => t.bs === space);
  const desks = own.flatMap((t) => (t.live && t.role === "agent" ? [t.address] : []));
  const labelled = [...own, ...(hasWindow ? [] : all.filter((t) => t.hs === space))].map(({ address }) => address);
  const roots = [...new Set([...desks, ...labelled.filter(isLive)])];
  const ended = [...labelled, ...was].filter((address) => !isLive(address));
  const ending = grow([...roots, ...ended], () => true);
  const closing = grow(shells, (t) => t.dies || !t.live);
  const depth = (address: string): number => {
    const parent = by.get(address)?.parent;
    return parent && ending.has(parent) && isLive(parent) ? depth(parent) + 1 : 0;
  };
  return {
    end: [...ending].filter(isLive).sort((a, b) => depth(a) - depth(b)),
    close: [...closing].filter((address) => isLive(address) && !ending.has(address)),
    problems: [
      ...(desks.length > 1 ? [`two desks claim space ${space}: ${desks.join(", ")}`] : []),
      ...[...roots, ...shells.filter(isLive)]
        .flatMap((address) => by.get(address) ?? [])
        .flatMap((t) =>
          isMine(t)
            ? []
            : [
                `terminal ${t.address} is labelled for another space (bercail.space ${t.bs ?? "none"}, herdr.space ${t.hs ?? "none"})`,
              ],
        ),
      ...all.flatMap((t) =>
        t.live && t.dies && !isMine(t) && (startedIn(t, ending) || startedIn(t, closing))
          ? [`terminal ${t.address} of space ${t.bs ?? t.hs} would end with ${t.parent}`]
          : [],
      ),
    ],
  };
};

const openWindow = Effect.flatMap(herdrQuiet(["status"]), ({ exitCode }) =>
  exitCode === 0 ? windowSpaces : Effect.undefined,
);

const NO_ANSWER = "neither the Herdr app nor hc answered in full";
export const worktreeSpace = (wt: string) => Effect.flatMap(openWindow, (window) => spaceOf(wt, window, NO_ANSWER));

// The first look. With no space on WT there is no terminal to end, and none is read.
export const firstLook = (wt: string) =>
  Effect.gen(function* () {
    const window = yield* openWindow;
    const space = yield* spaceOf(wt, window, NO_ANSWER);
    const shells = shellsOf(window, space);
    const all = space === "" ? [] : yield* terminals(shells);
    return { space, window: window !== undefined, terminals: all, tree: treeOf(all, space, !!window, shells, []) };
  });

// What a later look needs of the first.
export const Look = Schema.Struct({
  space: Schema.String,
  window: Schema.Boolean,
  terminals: Schema.Array(Terminal),
  tree: Schema.Struct({ end: Schema.Array(Schema.String), close: Schema.Array(Schema.String) }),
});

// At work, waiting on the person, or not saying: cleanup never ends or closes one.
export const isBusy = (status: string) => ["working", "blocked", "unknown"].includes(status);

// Why terminal T, still live, is not as cleanup found it, WAS: another process, another
// parent or label, not in the same PLACE of the tree of SPACE, at work, or gone silent.
const changed = (t: Terminal, was: Terminal | undefined, samePlace: boolean, space: string) => [
  ...(t.pid === was?.pid && t.start === was.start
    ? []
    : [
        `terminal ${t.address} is not the process cleanup checked (pid ${was?.pid} from ${was?.start}, now pid ${t.pid} from ${t.start})`,
      ]),
  ...(t.parent !== was?.parent || t.bs !== was.bs || t.hs !== was.hs
    ? [
        `terminal ${t.address} has another parent or space now (parent ${t.parent ?? "none"}, space ${t.bs ?? t.hs ?? "none"})`,
      ]
    : samePlace
      ? []
      : [`terminal ${t.address} is no longer where cleanup found it in space ${space}`]),
  ...(isBusy(t.status)
    ? [`terminal ${t.address} is ${t.status} now`]
    : t.status === "none" && was?.status !== "none"
      ? [`terminal ${t.address} no longer reports its status`]
      : []),
];

// A later look: what changed on WT since the FIRST. ended is each member hc has as
// finished or no longer knows; spared, the pid of every terminal live now, which cleanup
// leaves to hc. In problems: the space is no longer the one on WT (with no window it is
// known from the terminals cleanup ends, so none is fine), a member still live changed, or
// one joined. The terminals are read before that space, so a claim that read shows, the
// look at the space shows too.
export const laterLook = (wt: string, first: typeof Look.Type) =>
  Effect.gen(function* () {
    const { space, window, tree } = first;
    const shells = shellsOf(window ? yield* windowSpaces : undefined, space);
    const members = [...tree.end, ...tree.close];
    const all = yield* terminals([...shells, ...members]);
    const on = yield* spaceOf(wt, window ? yield* windowSpaces : undefined, "hc did not answer").pipe(
      Effect.catchTag("TwoSpaces", () => Effect.succeed("two spaces")),
    );
    const now = treeOf(all, space, window, shells, tree.end);
    const live = new Map(all.flatMap((t) => (t.live ? [[t.address, t]] : [])));
    const was = new Map(first.terminals.map((t) => [t.address, t]));
    const problems = [
      ...(on === space || (on === "" && !window)
        ? []
        : [`the Herdr space on the worktree is ${on || "none"} now, not ${space}`]),
      ...members
        .flatMap((address) => live.get(address) ?? [])
        .flatMap((t) => {
          const isIn = (part: ReadonlyArray<string>) => part.includes(t.address);
          const samePlace = isIn(tree.end) === isIn(now.end) && isIn(tree.close) === isIn(now.close);
          return changed(t, was.get(t.address), samePlace, space);
        }),
      ...[...now.end, ...now.close].flatMap((address) => {
        const status = live.get(address)?.status ?? "none";
        return members.includes(address)
          ? []
          : [
              `terminal ${address} joined the space after cleanup checked it${isBusy(status) ? `, and is ${status}` : ""}`,
            ];
      }),
      ...now.problems,
    ];
    const claimed = on === "" ? [] : [`Herdr space ${on} is on the worktree now`];
    return {
      ended: members.filter((address) => !live.has(address)),
      spared: [...live.values()].map(({ pid }) => pid),
      problems: space === "" ? claimed : problems,
    };
  });
