import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ProposalRef, TripDetail } from '@wayfinder/shared';
import { ApiError, type ApiErrorCode } from '../src/api';
import { confirmTrip, finalProblem, keyFor } from '../src/confirmation';
import { TripList } from '../src/history/HistoryView';
import { TripView } from '../src/TripView';

const proposal = (id: string): ProposalRef => ({
  proposalId: id,
  planDigest: 'a'.repeat(64),
  expiresAt: '2026-12-19T19:42:00.000Z',
});
const saved = { tripId: 't', revision: 1, status: 'confirmed' as const };
const fail = (code: ApiErrorCode) => new ApiError(code, code);

describe('confirmTrip', () => {
  it('uses one key per proposal, for every attempt', async () => {
    expect(keyFor('p1')).toBe(keyFor('p1'));
    expect(keyFor('p1')).not.toBe(keyFor('p2'));
    const send = vi.fn().mockRejectedValueOnce(fail('unreachable')).mockResolvedValue(saved);
    await expect(confirmTrip(proposal('p3'), send)).rejects.toMatchObject({ code: 'unreachable' });
    await confirmTrip(proposal('p3'), send);
    expect(send.mock.calls.map((call) => call[1] as string)).toEqual([keyFor('p3'), keyFor('p3')]);
  });

  it('sends the digest of the plan it was given, not an earlier one', async () => {
    const send = vi.fn().mockResolvedValue(saved);
    await confirmTrip(proposal('p4'), send);
    const shown = { ...proposal('p4'), planDigest: 'b'.repeat(64) };
    await confirmTrip(shown, send);
    expect(send).toHaveBeenLastCalledWith(shown, keyFor('p4'));
  });

  it('waits quietly while the same request is being processed', async () => {
    const busy = fail('idempotency_in_progress');
    const send = vi.fn().mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    send.mockResolvedValue(saved);
    const sleep = vi.fn(() => Promise.resolve());
    expect(await confirmTrip(proposal('p5'), send, sleep)).toEqual(saved);
    expect(sleep.mock.calls).toEqual([[400], [400]]);
    expect(new Set(send.mock.calls.map((call) => call[1] as string)).size).toBe(1);
  });

  it('gives up after three retries, and never retries anything else', async () => {
    const sleep = () => Promise.resolve();
    const busy = vi.fn().mockRejectedValue(fail('idempotency_in_progress'));
    await expect(confirmTrip(proposal('p6'), busy, sleep)).rejects.toThrow();
    expect(busy).toHaveBeenCalledTimes(4);
    const gone = vi.fn().mockRejectedValue(fail('proposal_expired'));
    await expect(confirmTrip(proposal('p7'), gone, sleep)).rejects.toThrow();
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it('tells a plan that is gone from an error worth retrying', () => {
    const gone = 'This plan changed or expired, please plan again.';
    for (const code of ['proposal_superseded', 'proposal_expired', 'plan_mismatch'] as const) {
      expect(finalProblem(code)).toBe(gone);
    }
    expect(finalProblem('proposal_consumed')).toContain('already saved');
    expect(finalProblem('unreachable')).toBeNull();
    expect(finalProblem('idempotency_in_progress')).toBeNull();
  });
});

describe('history', () => {
  const trip: TripDetail = {
    id: 't',
    status: 'confirmed',
    revision: 1,
    originLabel: 'Current location',
    deadlineLocal: '16:30',
    timeZone: 'America/St_Johns',
    createdAt: '2026-12-19T03:00:00.000Z',
    confirmedAt: '2026-12-19T03:00:00.000Z',
    stops: [
      {
        kind: 'stop',
        category: 'fuel',
        label: 'my gas stop',
        name: 'Iceberg Fuels',
        shortAddress: '1 Example Road',
        dwellMin: 7,
      },
      {
        kind: 'destination',
        category: null,
        label: 'the mall',
        name: null,
        shortAddress: null,
        dwellMin: null,
      },
    ],
    namesAvailable: false,
  };

  it('shows a name from Google as such, and the label where there is none', () => {
    const shown = renderToStaticMarkup(<TripView trip={trip} />);
    expect(shown).toMatch(/Place name from Google:<\/small> <q class="place-name">Iceberg Fuels/);
    expect(shown).not.toContain('my gas stop');
    expect(shown).toContain('the mall');
    expect(shown).toContain('could not be loaded');
    expect(shown).toContain('4:30 PM NT');
    expect(shown).toContain('Dec 18, 2026, 11:30 PM NT'); // the day in the trip's zone, not UTC
    expect(
      renderToStaticMarkup(<TripView trip={{ ...trip, namesAvailable: true }} />),
    ).not.toContain('could not be loaded');
  });

  it('lists trips by the label', () => {
    const summary = {
      id: 't',
      createdAt: trip.createdAt,
      status: trip.status,
      destinationLabel: 'the mall',
      destinationName: null,
      stopCount: 1,
    };
    const list = { trips: [summary], timeZone: trip.timeZone, nextCursor: null };
    const shown = renderToStaticMarkup(<TripList list={list} onOpen={() => undefined} />);
    expect(shown).toContain('the mall');
    expect(shown).toContain('1 stop on the way');
    // The sentence is the server's: the app has no time of its own in it.
    const ended = {
      status: 'cancelled' as const,
      endReason: 'abandoned' as const,
      endMessage: 'Ended automatically after 7 minutes without location',
    };
    const trips = [{ ...summary, ...ended }];
    for (const view of [
      <TripList key="list" list={{ ...list, trips }} onOpen={() => undefined} />,
      <TripView key="trip" trip={{ ...trip, ...ended }} />,
    ]) {
      expect(renderToStaticMarkup(view)).toContain(ended.endMessage);
    }
    expect(
      renderToStaticMarkup(<TripList list={{ ...list, trips: [] }} onOpen={() => undefined} />),
    ).toContain('No saved trips');
  });
});
