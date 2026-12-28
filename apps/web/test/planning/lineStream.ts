// A planning turn told in lines, as the server sends it. The test decides when each part comes.
import {
  PLAN_TURN_LINES_TYPE,
  PlanStep,
  type PlanTurnLine,
  type PlanTurnResponse,
} from '@wayfinder/shared';

export const UNDERSTOOD: PlanStep = {
  kind: 'understood',
  destination: 'Signal Hill',
  stops: [{ category: 'fuel' }],
  arriveByIso: null,
  timeZone: 'America/St_Johns',
};
export const SIGNAL_HILL = { name: 'Signal Hill', location: { lat: 47.57, lng: -52.6819 } };
export const FOUND: PlanStep = { kind: 'destination', places: [SIGNAL_HILL] };
/** Three points, one short part and one long one. */
export const ROAD: PlanStep = {
  kind: 'direct_route',
  encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
};
export const STOPS: PlanStep = {
  kind: 'stop_places',
  places: [
    { category: 'fuel', location: { lat: 47.571, lng: -52.7 } },
    { category: 'fuel', location: { lat: 47.572, lng: -52.72 } },
  ],
};
export const COMPARING: PlanStep = { kind: 'comparing' };

export const stepLine = (step: unknown) => JSON.stringify({ type: 'step', step });
export const answerLine = (answer: PlanTurnResponse) => JSON.stringify({ type: 'answer', answer });

export function lineStream() {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = {
    cancelled: false,
    response: new Response(
      new ReadableStream<Uint8Array>({
        start: (c) => void (controller = c),
        cancel: () => void (stream.cancelled = true),
      }),
      { headers: { 'Content-Type': `${PLAN_TURN_LINES_TYPE}; charset=utf-8` } },
    ),
    bytes: (bytes: Uint8Array) => controller?.enqueue(bytes),
    text: (text: string) => stream.bytes(new TextEncoder().encode(text)),
    line: (line: PlanTurnLine) => stream.text(`${JSON.stringify(line)}\n`),
    step: (step: PlanStep) => stream.line({ type: 'step', step: PlanStep.parse(step) }),
    answer: (answer: PlanTurnResponse) => stream.line({ type: 'answer', answer }),
    end: () => controller?.close(),
    /** As fetch does it: what is being read fails too. */
    fail: () => controller?.error(new DOMException('The operation was aborted.', 'AbortError')),
  };
  return stream;
}
