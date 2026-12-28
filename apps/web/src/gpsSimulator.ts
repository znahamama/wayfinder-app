// A simulated drive for development and demos. The car moves all the time while it plays, along one
// line: its way. The map draws it from there for every frame, and every 3 s its place goes through the
// same endpoint as that of a real device. A wrong turn or a new route changes only what is ahead of the
// car on that line, so the car never jumps and never waits. Nothing here is real location data.
import {
  decodePolyline,
  distanceToPathMeters,
  exactHaversineMeters,
  type LatLngPoint,
  type NavigationRoute,
} from '@wayfinder/shared';
import type { Fix } from './locationSource';
import { turnBetween } from './trip/drivingView';
import { bearing, pointAt, stopsAlong, trackOf, type Track } from './trip/routeProgress';
import type { CarNow, DrivenCar } from './trip/useGlide';

/** Between two positions that are sent. */
export const STEP_MS = 3_000;
/** 1x. */
export const CITY_SPEED_MPS = 14;
const STEP_M = (CITY_SPEED_MPS * STEP_MS) / 1000;
/** From standing to the chosen speed, and back. */
const CHANGE_S = 1;
/** Pause is a button and no traffic light. */
const PAUSE_S = 0.15;
/** At most this fast into the side road, and this fast where the car turns around. */
const TURN_OFF_MPS = 2 * CITY_SPEED_MPS;
const TURN_AROUND_MPS = 4;
/** A longer time is driven in parts of this. */
const TICK_MS = 20;
/** The answer about a road is mostly there after this time. A fast car does not brake before that. */
const HOLD_MS = 500;
/** Closer than this to its goal the car is there. */
const THERE_M = 0.05;

const GOOD_ACCURACY_M = 8;
const POOR_ACCURACY_M = 120;
/** The server's limit. Three samples in a row beyond it bring a reroute. */
const OFF_ROUTE_M = 50;
const OFF_ROUTE_SAMPLES = 3;
/** The server's limit too. Closer than this to the next stop the car arrives. */
const ARRIVAL_M = 40;
/** However the samples fall, at 1x three of them are on a stretch of this length. */
const CLEAR_FOR_M = OFF_ROUTE_SAMPLES * STEP_M;
/** A route that replaces another one is joined no further along than this. */
const JOIN_WITHIN_M = 100;
/** A route that starts this close to an earlier position of the car was computed from there. */
const STARTS_AT_M = 50;
const TRAIL_LENGTH = 10;
/** Level with the car still counts as ahead: a drawn route is exact to about a metre. */
const LEVEL_M = 2;
const METRES_PER_DEGREE = 111_195;
/** What the server takes: the route from the car on. */
export const AHEAD_M = 1_000;
const AHEAD_POINTS = 300;
/** Two drawings of one road differ by less than this, and mostly by less than the second one. */
const SAME_ROAD_M = 15;
const SAME_LINE_M = 3;
/** A drawn point is rounded by about this much. */
const SAME_POINT_M = 1;
/** A route that goes the same way as the car, this close beside it, is joined without going back. */
const BESIDE_M = 25;
const SAME_WAY_DEG = 30;
/** More than a corner. */
const GOES_BACK_DEG = 135;
/** The road counts over this much of it, to say which way it goes. */
const COURSE_M = 10;
/** So much of the road behind the car is kept: the camera looks back, and the car may go back. */
const KEPT_M = 300;

const LOOK_EVERY_M = 5;

/** A search for a side road: this many questions, this far apart in time. */
export const MAX_TRIES = 5;
export const TRY_EVERY_MS = 6_000;
/** Closer than this to the next stop no road can leave the route before the car arrives. */
const LOOK_BEFORE_STOP_M = 4 * STEP_M;
/**
 * So many samples off the route before the car goes back. The server waits 30 s between two reroutes
 * (10 samples) and then wants three of them.
 */
export const STAY_OFF_SAMPLES = 15;

export interface RoadQuestion {
  /** The car, on the route. When it is fast: the place where it will be slow enough to turn. */
  position: LatLngPoint;
  /** The direction of the route there, in whole degrees from north. */
  heading: number;
  /** The route from there on. */
  ahead: LatLngPoint[];
  /** How far along `ahead` the next stop is, or its length when the stop is further away. */
  stopM: number;
}

/** Finds real roads for a wrong turn, the best one first. */
export type FindRoads = (question: RoadQuestion) => Promise<LatLngPoint[][]>;

interface Search {
  find: FindRoads;
  tries: number;
  /** By the clock of the drive. */
  askedAt: number;
  /** Where on the route the question was about. */
  askedM: number;
  /** An answer is on its way. */
  waiting: boolean;
}

/**
 * What the button shows. `looking`: for a road. `coming`: it has one, and the car is still on the
 * route. `taken`: the car is off the route, on that road.
 */
export type Turn = 'none' | 'looking' | 'coming' | 'taken';

/** A wrong turn under way. What ends with `At` is along the way of the car, the rest along a road. */
interface WrongTurn {
  road: Track;
  /** The last place where the road and the route are one line, along the one and the other. */
  leavesM: number;
  routeM: number;
  /** For the server the road is off the route from here on, without a break up to `endsM`. */
  clearFromM: number;
  /** The car turns around here: the road ends, comes back to the route, or gets near the stop. */
  endsM: number;
  junctionAt: number;
  clearAt: number;
  /** So many samples were off the route. */
  offRoute: number;
  /** Away from the junction. */
  outward: boolean;
  /** Back on the route. Null until the car is on its way there. */
  homeAt: number | null;
}

/** Where the way of the car is the route: from `fromAt` along the way, which is `routeM` along it. */
interface Leg {
  /** Along the route: the car goes over to it from here on, and is on it at `routeM`. */
  joinsM: number;
  fromAt: number;
  toAt: number;
  routeM: number;
}

/** A place where the car gets onto the route. */
interface Joint {
  /** From the car along its own road. Negative: back. */
  roadM: number;
  routeM: number;
}

export class GpsSimulator implements DrivenCar {
  /** Multiplies the speed of the car. The number of samples per minute stays the same. */
  speed = 1;
  poorAccuracy = false;
  /** Called when `turn` or `slower` has changed by itself. */
  onTurn: () => void = () => undefined;
  /** Called when a search ended without a road. */
  onNoRoad: () => void = () => undefined;

  /** What the car drives: a part of what is behind it, and all that is decided. */
  private way: Track;
  private carAt = 0;
  /** Where the way goes back on itself. */
  private bends: number[] = [];
  private leg: Leg = { joinsM: 0, fromAt: 0, toAt: 0, routeM: 0 };
  private route: Track = trackOf([]);
  /** Where the next stop is on the route. The way ends there, until Continue. */
  private stopM = 0;
  private revision = 0;

  private playing = false;
  private mps = 0;
  /** How quickly the speed changes, in metres a second for each second. */
  private pull = CITY_SPEED_MPS;
  private pausePull = 0;
  /** The time of the last look at the car. */
  private seenAt: number | null = null;
  /** Milliseconds and metres driven. */
  private clock = 0;
  private drivenM = 0;

  private wrongTurn: WrongTurn | null = null;
  /** Another one, or null, makes the answer to its question late. */
  private search: Search | null = null;
  /** The last samples, the newest at the end. */
  private trail: { at: LatLngPoint; drivenM: number }[];

  constructor(at: LatLngPoint) {
    this.way = trackOf([at]);
    this.trail = [{ at, drivenM: 0 }];
  }

  // ---- the drive ----

  play(now: number): void {
    this.at(now);
    this.playing = true;
  }

  pause(now: number): void {
    this.at(now);
    this.playing = false;
    this.pausePull = this.mps / PAUSE_S;
  }

  /**
   * The car at this time, for the map and for a sample alike. After a long time without a look, as in
   * a hidden tab, it has come no further than between two samples.
   */
  at(now: number): CarNow {
    const ms = now - (this.seenAt ?? now);
    this.seenAt = now;
    if (ms > 0) this.drive(Math.min(ms, STEP_MS));
    return {
      place: this.place(),
      road: this.way,
      roadM: this.carAt,
      speed: this.mps,
      revision: this.revision,
      along: this.routeNow(),
    };
  }

  drive(ms: number): void {
    this.andTell(() => {
      for (let left = ms; left > 0; left -= TICK_MS) this.move(Math.min(left, TICK_MS) / 1000);
    });
  }

  private andTell(change: () => void): void {
    const before = `${this.turn} ${this.slower}`;
    change();
    if (`${this.turn} ${this.slower}` !== before) this.onTurn();
  }

  private move(seconds: number): void {
    if (this.playing) {
      this.clock += seconds * 1000;
      this.lookAgain();
      this.decide();
    }
    const full = this.fullMps() / CHANGE_S;
    // After a change to a lower speed the car brakes as from the higher one, until it is there.
    this.pull = this.mps > this.fullMps() ? Math.max(this.pull, full) : full;
    const most = this.playing ? this.mostMps() : 0;
    // A little more than was reckoned with, so that it is always in time.
    const brakes = this.playing ? 1.5 * this.pull : this.pausePull;
    this.mps =
      this.mps < most
        ? Math.min(most, this.mps + this.pull * seconds)
        : Math.max(most, this.mps - brakes * seconds);
    const before = this.carAt;
    this.carAt = Math.min(before + this.mps * seconds, this.way.length);
    if (this.way.length - this.carAt < THERE_M) {
      this.carAt = this.way.length;
      this.mps = 0;
    }
    this.drivenM += this.carAt - before;
    const home = this.wrongTurn?.homeAt ?? null;
    if (home !== null && this.carAt >= home) this.wrongTurn = null;
  }

  private fullMps(): number {
    return CITY_SPEED_MPS * this.speed;
  }

  /** The speed from which the car can still get down to `to` in this many metres. */
  private before(to: number, metres: number): number {
    return Math.sqrt(to ** 2 + 2 * this.pull * Math.max(0, metres));
  }

  private brakingM(to: number): number {
    return Math.max(0, this.mps ** 2 - to ** 2) / (2 * this.pull);
  }

  private mostMps(): number {
    const { carAt, way, wrongTurn } = this;
    const bend = this.bends.find((at) => at > carAt) ?? Infinity;
    // A side road goes on before the car gets to its end.
    const goalAt = wrongTurn && wrongTurn.homeAt === null ? Infinity : way.length;
    return Math.min(
      this.fullMps(),
      this.turnMps(),
      this.before(TURN_AROUND_MPS, bend - carAt),
      this.before(0, goalAt - carAt),
    );
  }

  /** How fast the car may be here, for the wrong turn alone. */
  private turnMps(): number {
    const { search, wrongTurn: turn, carAt } = this;
    // Slow while a road is looked for, or the car would be past the junction by then.
    if (search) {
      const holds = search.tries === 1 && this.clock - search.askedAt < HOLD_MS;
      return holds ? Infinity : CITY_SPEED_MPS;
    }
    // After its last sample no new route is expected any more.
    if (!turn || turn.homeAt !== null || turn.offRoute >= STAY_OFF_SAMPLES) return Infinity;
    const leftM = turn.junctionAt - carAt;
    // A junction that is already near is no reason to speed up first.
    const isNear = leftM < this.fullMps() * CHANGE_S;
    // 1x where the samples count: three of them fit for certain, and a new route begins beside the car.
    return Math.min(
      isNear ? Math.max(this.mps, TURN_OFF_MPS) : Infinity,
      this.before(TURN_OFF_MPS, leftM),
      this.before(CITY_SPEED_MPS, turn.clearAt - carAt),
    );
  }

  /** Puts the car on another way. It is `carAt` along it, at the very place where it was. */
  private takeWay(way: Track, carAt: number): void {
    this.way = way;
    this.carAt = carAt;
    this.bends = way.metres.filter((at) => at > carAt && goesBackAt(way, at));
  }

  private place(): LatLngPoint {
    return pointAt(this.way, this.carAt) as LatLngPoint; // the way has at least one point
  }

  /** How far along the route the car is. Beside it: where it left it, or where it will join it. */
  private routeNow(): number {
    const { joinsM, fromAt, toAt, routeM } = this.leg;
    return Math.max(joinsM, routeM + Math.min(this.carAt, toAt) - fromAt);
  }

  // ---- the samples ----

  /** What a device would say now. Ask only when it is sent: the samples of a wrong turn count. */
  sample(): Fix {
    const turn = this.wrongTurn;
    this.andTell(() => {
      if (turn && this.carAt >= turn.clearAt) turn.offRoute += 1;
    });
    this.trail = [...this.trail, { at: this.place(), drivenM: this.drivenM }].slice(-TRAIL_LENGTH);
    return this.current();
  }

  current(): Fix {
    return { ...this.place(), accuracyM: this.poorAccuracy ? POOR_ACCURACY_M : GOOD_ACCURACY_M };
  }

  // ---- a new route ----

  /** Give it every route. The same revision again changes nothing. */
  follow(route: NavigationRoute): void {
    if (route.revision === this.revision) return;
    // After a page reload the car may be in the middle of its first route. A later one starts at the
    // car, and where it passes close by again is not the place to join it.
    const isFirst = this.revision === 0;
    this.revision = route.revision;
    this.wrongTurn = null;
    this.search = null;
    this.route = trackOf(decodePolyline(route.encodedPolyline));
    this.stopM = stopsAlong(this.route, route.stops.slice(0, 1))[0] ?? this.route.length;
    this.joinAt(isFirst ? this.nearest(this.stopM) : this.whereToJoin());
  }

  /** The nearest point of the route, in a straight line. */
  private nearest(withinM: number): Joint {
    return { roadM: 0, routeM: nearestOn(this.route, this.place(), 0, withinM).alongM };
  }

  /**
   * The car drives on along its own road until that is the route. Where the route has turned off
   * behind it or leads back, it turns around as the route does.
   */
  private whereToJoin(): Joint {
    const { way, carAt, route } = this;
    const withinM = Math.min(this.joinWithinM(), this.stopM);
    const heading = courseAt(way, carAt);
    if (heading === null) return this.nearest(withinM);

    const onM = Math.min(JOIN_WITHIN_M, way.length - carAt);
    for (let roadM = 0; roadM <= onM; roadM += LOOK_EVERY_M) {
      const point = pointAt(way, carAt + roadM) ?? this.place();
      const course = courseAt(way, carAt + roadM) ?? heading;
      const found = nearestAhead(route, point, course, withinM + roadM);
      if (!found || found.distance > BESIDE_M) continue;
      const turned = Math.abs(turnBetween(course, courseAt(route, found.alongM) ?? course));
      if (found.distance <= SAME_LINE_M || turned <= SAME_WAY_DEG) {
        return { roadM, routeM: found.alongM };
      }
    }
    for (const near of [SAME_LINE_M, SAME_ROAD_M]) {
      let best: (Joint & { distance: number }) | null = null;
      for (let backM = 0; backM <= Math.min(carAt, withinM); backM += 1) {
        const point = pointAt(way, carAt - backM) ?? this.place();
        const { alongM, distance } = nearestOn(route, point, 0, withinM);
        if (best && distance >= best.distance) return best;
        if (distance <= near) best = { roadM: -backM, routeM: alongM, distance };
      }
      if (best) return best;
    }
    // No road that the car knows leads there.
    const ahead = nearestAhead(route, this.place(), heading, withinM);
    return ahead ? { roadM: 0, routeM: ahead.alongM } : this.nearest(withinM);
  }

  /**
   * The car drove on while the route was computed, so it is about that far along it. Looking much
   * further would skip a place where the route turns around.
   */
  private joinWithinM(): number {
    const [start] = this.route.points;
    if (!start) return 0;
    let best = { withinM: JOIN_WITHIN_M, distance: STARTS_AT_M };
    for (const { at, drivenM } of [...this.trail].reverse()) {
      const distance = exactHaversineMeters(at, start);
      if (distance < best.distance) {
        best = { withinM: (this.drivenM - drivenM) * 1.1 + 20, distance };
      }
    }
    return best.withinM;
  }

  /** The new way: along the car's own road to that place, and from there along the route to the stop. */
  private joinAt({ roadM, routeM }: Joint): void {
    const { way, carAt, route, stopM } = this;
    const past = part(way, carAt - KEPT_M, carAt);
    const own =
      roadM < 0 ? part(way, carAt + roadM, carAt).reverse() : part(way, carAt, carAt + roadM);
    const [leaves, joins] = [own.at(-1), pointAt(route, routeM)];
    const gapM = leaves && joins ? exactHaversineMeters(leaves, joins) : 0;
    // Between two drawings of one road it goes over little by little, and not across the road.
    const overM = gapM <= SAME_ROAD_M ? Math.min(3 * gapM, 12) : 0;
    const joinsM = Math.min(routeM + overM, stopM);
    const rest = part(route, joinsM, stopM);

    const [heading, next] = [courseAt(way, carAt), courseAt(trackOf([...own, ...rest]), 0)];
    const turns = heading === null || next === null ? 0 : Math.abs(turnBetween(heading, next));
    // A car that is moving cannot turn on the spot.
    const out =
      turns > GOES_BACK_DEG ? part(way, carAt, carAt + this.brakingM(TURN_AROUND_MPS)) : [];
    const before = [...past, ...out, ...[...out].reverse(), ...own];
    this.takeWay(trackOf([...before, ...rest]), trackOf(past).length);
    const fromAt = trackOf([...before, ...rest.slice(0, 1)]).length;
    this.leg = { joinsM: Math.min(routeM, joinsM), fromAt, toAt: Infinity, routeM: joinsM };
  }

  // ---- a wrong turn ----

  /**
   * A wrong turn on a real road. The car drives on along the route while a road is looked for. Where
   * none fits, it asks again further on, until there are no tries left or the next stop is near.
   */
  async askWrongTurn(find: FindRoads): Promise<void> {
    if (this.route.points.length < 2 || this.turning) return;
    this.search = { find, tries: 0, askedAt: 0, askedM: 0, waiting: false };
    await this.lookForRoad();
  }

  private async lookForRoad(): Promise<void> {
    const { search } = this;
    if (!search) return;
    const question = this.question();
    if (!question) return this.giveUp();
    search.tries += 1;
    search.askedAt = this.clock;
    search.askedM = this.askM();
    search.waiting = true;
    const roads = await search.find(question).catch(() => []);
    if (this.search !== search) return;
    search.waiting = false;
    if (roads.some((road) => this.takeRoad(trackOf(road), search.askedM))) {
      this.search = null;
      this.onTurn();
    } else if (search.tries >= MAX_TRIES) this.giveUp();
  }

  private giveUp(): void {
    this.search = null;
    this.onTurn();
    this.onNoRoad();
  }

  /** The next try, when it is time for it. Near the next stop the search ends at once. */
  private lookAgain(): void {
    const { search } = this;
    if (!search || search.waiting) return;
    if (this.clock - search.askedAt >= TRY_EVERY_MS || this.nearStop()) void this.lookForRoad();
  }

  /** From here on the car is slow enough for a side road, also when the answer takes a moment. */
  private askM(): number {
    const brakingM = this.brakingM(CITY_SPEED_MPS);
    return this.routeNow() + brakingM + (brakingM > 0 ? (this.mps * HOLD_MS) / 1000 : 0);
  }

  private nearStop(): boolean {
    return this.stopM - this.askM() < LOOK_BEFORE_STOP_M;
  }

  /** Null when the next stop is too close for a wrong turn. */
  private question(): RoadQuestion | null {
    const { route, stopM } = this;
    const fromM = this.askM();
    const heading = courseAt(route, fromM);
    const position = pointAt(route, fromM);
    if (this.nearStop() || heading === null || !position) return null;
    const ahead = part(route, fromM, fromM + AHEAD_M).slice(0, AHEAD_POINTS);
    return {
      position,
      heading: Math.round(heading) % 360,
      ahead,
      stopM: Math.min(stopM - fromM, trackOf(ahead).length),
    };
  }

  /** Ends a search. An answer that is still on its way comes too late. A turn under way goes on. */
  dropQuestion(): void {
    this.search = null;
  }

  get turn(): Turn {
    if (this.search) return 'looking';
    if (!this.wrongTurn) return 'none';
    return this.carAt > this.wrongTurn.junctionAt ? 'taken' : 'coming';
  }

  /** A wrong turn makes the car slower than `speed` says. */
  get slower(): boolean {
    return this.turnMps() < this.fullMps() - 0.01;
  }

  /** From the first question for a road until the car is back on a route. */
  get turning(): boolean {
    return this.turn !== 'none';
  }

  /**
   * Leaves the route for `road`. False, and nothing changes, when it does not begin where it was asked
   * for, does not lead off the route for certain, passes the next stop before that, where the car would
   * arrive instead, or when the car is too close to the junction to slow down for it.
   */
  private takeRoad(road: Track, askedM: number): boolean {
    const asked = pointAt(this.route, askedM);
    if (!asked) return false;
    const start = nearestOn(road, asked, 0, 2 * JOIN_WITHIN_M);
    if (start.distance > SAME_ROAD_M) return false;
    const { leaves, junctionM } = this.whereItLeaves(road, start, askedM);
    if (leaves.routeM < this.routeNow() + this.brakingM(TURN_OFF_MPS)) return false;
    const clear = this.clearPart(road, start.alongM);
    if (!clear) return false;

    const { way, leg, carAt } = this;
    const leavesAt = leg.fromAt + leaves.routeM - leg.routeM;
    const before = part(way, 0, Math.max(carAt, leavesAt - 2 * leaves.distance));
    const side = part(road, leaves.roadM, clear.toM);
    this.takeWay(trackOf([...before, ...side]), carAt);
    this.leg = { ...leg, toAt: leavesAt };
    /** From along the road to along the way. */
    const shift = trackOf([...before, ...side.slice(0, 1)]).length - leaves.roadM;
    this.wrongTurn = {
      road,
      leavesM: leaves.roadM,
      routeM: leaves.routeM,
      clearFromM: clear.fromM,
      endsM: clear.toM,
      junctionAt: shift + junctionM,
      clearAt: shift + clear.fromM,
      offRoute: 0,
      outward: true,
      homeAt: null,
    };
    return true;
  }

  /**
   * Shortly before the end of the side road: the car turns around. As long as a new route may still
   * come it stays where the server sees it off the route, to and fro. After that it drives back.
   */
  private decide(): void {
    const { wrongTurn: turn, way, carAt } = this;
    if (!turn || turn.homeAt !== null) return;
    if (way.length - carAt > this.brakingM(TURN_AROUND_MPS) + LOOK_EVERY_M) return;
    const { road, clearFromM, endsM, leavesM, routeM, outward } = turn;
    const goesHome = turn.offRoute >= STAY_OFF_SAMPLES;
    const farM = outward ? endsM : clearFromM;
    const more = goesHome
      ? part(road, leavesM, farM).reverse()
      : outward
        ? part(road, clearFromM, endsM).reverse()
        : part(road, clearFromM, endsM);
    turn.outward = !outward;
    const before = [...way.points, ...more];
    const rest = goesHome ? part(this.route, routeM, this.stopM) : [];
    this.takeWay(trackOf([...before, ...rest]), carAt);
    if (!goesHome) return;
    turn.homeAt = trackOf([...before, ...rest.slice(0, 1)]).length;
    this.leg = { joinsM: routeM, fromAt: turn.homeAt, toAt: Infinity, routeM };
  }

  /**
   * The first part of the road that is off the route for the server, and long enough for its three
   * samples at 1x. Null when there is none before the car would arrive at the next stop. All of the
   * route counts here, also what is behind the car, because it does for the server.
   */
  private clearPart(road: Track, fromM: number): { fromM: number; toM: number } | null {
    const stop = pointAt(this.route, this.stopM) ?? this.place();
    /** Null: on the route. */
    let clearFromM: number | null = null;
    let lastM = fromM;
    for (let next = fromM; next < road.length + LOOK_EVERY_M; next += LOOK_EVERY_M) {
      const atM = Math.min(next, road.length);
      const point = pointAt(road, atM) ?? this.place();
      if (exactHaversineMeters(point, stop) <= ARRIVAL_M) break;
      if (distanceToPathMeters(point, this.route.points) > OFF_ROUTE_M) {
        clearFromM ??= atM;
        lastM = atM;
      } else if (clearFromM !== null) {
        if (lastM - clearFromM >= CLEAR_FOR_M) break;
        clearFromM = null;
      }
    }
    if (clearFromM === null || lastM - clearFromM < CLEAR_FOR_M) return null;
    return { fromM: clearFromM, toM: lastM };
  }

  /**
   * `leaves`: the last place where the road and the route are one line, as well as the two are drawn.
   * `junctionM`: the last one where they are about the same road, along that road.
   */
  private whereItLeaves(road: Track, start: Found, askedM: number) {
    let last = { roadM: start.alongM, routeM: askedM, distance: start.distance };
    let line = last;
    for (let { roadM } = last; roadM <= road.length; roadM += LOOK_EVERY_M / 2) {
      const point = pointAt(road, roadM) ?? this.place();
      const on = nearestOn(this.route, point, last.routeM, last.routeM + STEP_M);
      if (on.distance > SAME_ROAD_M) break;
      last = { roadM, routeM: on.alongM, distance: on.distance };
      if (on.distance <= Math.max(SAME_POINT_M, line.distance)) line = last;
    }
    return { leaves: line, junctionM: last.roadM };
  }
}

/** The points of a track from one place along it to another. One point when that is no way at all. */
function part(track: Track, fromM: number, toM: number): LatLngPoint[] {
  const [from, to] = [Math.max(0, fromM), Math.min(toM, track.length)];
  const [first, last] = [pointAt(track, from), pointAt(track, to)];
  if (!first || !last) return [];
  if (to <= from) return [first];
  const inside = track.points.filter((_, i) => {
    const metres = track.metres[i] ?? 0;
    return metres > from && metres < to;
  });
  return [first, ...inside, last];
}

/** Which way the track goes on from here, or came to its end. Null where it has no length. */
function courseAt(track: Track, alongM: number): number | null {
  const fromM = Math.max(0, Math.min(alongM, track.length - COURSE_M));
  const [a, b] = [pointAt(track, fromM), pointAt(track, fromM + COURSE_M)];
  return a && b && exactHaversineMeters(a, b) >= 1 ? bearing(a, b) : null;
}

function goesBackAt(track: Track, alongM: number): boolean {
  const [a, at, b] = [alongM - COURSE_M, alongM, alongM + COURSE_M].map((metres) =>
    pointAt(track, Math.max(0, metres)),
  );
  if (!a || !at || !b) return false;
  if (Math.min(exactHaversineMeters(a, at), exactHaversineMeters(at, b)) < 1) return false;
  return Math.abs(turnBetween(bearing(a, at), bearing(at, b))) > GOES_BACK_DEG;
}

/** From `a` to `b`, in metres. */
function offset(a: LatLngPoint, b: LatLngPoint) {
  return {
    north: (b.lat - a.lat) * METRES_PER_DEGREE,
    east: (b.lng - a.lng) * METRES_PER_DEGREE * Math.cos((a.lat * Math.PI) / 180),
  };
}

interface Found {
  alongM: number;
  distance: number;
}

/** The nearest point of the part of the track between two distances along it. */
function nearestOn(track: Track, point: LatLngPoint, minM: number, maxM: number): Found {
  let best = { alongM: minM, distance: Infinity };
  track.points.forEach((b, i) => {
    const a = track.points[Math.max(0, i - 1)] ?? b;
    const [fromM, toM] = [track.metres[Math.max(0, i - 1)] ?? 0, track.metres[i] ?? 0];
    if (fromM > maxM || toM < minM) return;
    const [side, to] = [offset(a, b), offset(a, point)];
    const length2 = side.north ** 2 + side.east ** 2;
    const t = length2 === 0 ? 0 : (to.north * side.north + to.east * side.east) / length2;
    const wantedM = fromM + (toM - fromM) * t;
    const alongM = Math.min(Math.max(wantedM, fromM, minM), toM, maxM);
    const distance = exactHaversineMeters(point, pointAt(track, alongM) ?? b);
    if (distance < best.distance) best = { alongM, distance };
  });
  return best;
}

/**
 * The nearest point of the track that is not behind a car at `car` going `heading`, to about a metre.
 * Of two that are equally near the first one counts. Null when all points up to `withinM` are behind.
 */
function nearestAhead(
  track: Track,
  car: LatLngPoint,
  heading: number,
  withinM: number,
): Found | null {
  let best: Found | null = null;
  const north = Math.cos((heading * Math.PI) / 180);
  const east = Math.sin((heading * Math.PI) / 180);
  const endM = Math.min(withinM, track.length);
  for (let next = 0; next < endM + 1; next += 1) {
    const alongM = Math.min(next, endM);
    const on = pointAt(track, alongM);
    if (!on) break;
    const to = offset(car, on);
    if (to.north * north + to.east * east < -LEVEL_M) continue;
    const distance = Math.hypot(to.north, to.east);
    if (!best || distance < best.distance - 1) best = { alongM, distance };
  }
  return best;
}
