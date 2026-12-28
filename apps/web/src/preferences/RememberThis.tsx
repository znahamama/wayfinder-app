// The offer to keep something the request named. It is saved by the tap, and by nothing else.
import { useState } from 'react';
import type { PreferenceInput } from '@wayfinder/shared';
import { savePreference, toApiError } from '../api';
import { notDone } from '../lib/copy';
import { StatusLine } from '../planning/StatusLine';
import { Button } from '../ui/Button';
import { inWords, valueLabel } from './copy';
import { usePreferenceActions } from './PreferenceActions';

export function RememberThis() {
  const offered = usePreferenceActions()?.canRemember ?? [];
  return offered.map((preference) => (
    <Offer key={`${preference.key}:${preference.value}`} preference={preference} />
  ));
}

function Offer({ preference }: { preference: PreferenceInput }) {
  const [state, setState] = useState<'open' | 'saving' | 'saved'>('open');
  const [problem, setProblem] = useState<string | null>(null);

  async function save(): Promise<void> {
    setState('saving');
    setProblem(null);
    try {
      await savePreference(preference);
      setState('saved');
    } catch (err) {
      setProblem(notDone('saved', toApiError(err)));
      setState('open');
    }
  }

  return (
    <div className="wf-remember" role="status">
      {state === 'saved' ? (
        <p>Saved for later trips: {inWords(preference)}. Change or delete it under Preferences.</p>
      ) : (
        <>
          <p>Use “{valueLabel(preference)}” for later trips too?</p>
          <Button
            disabled={state === 'saving'}
            aria-busy={state === 'saving' || undefined}
            onClick={() => void save()}
          >
            Remember this
          </Button>
          {problem && <StatusLine tone="problem">{problem}</StatusLine>}
        </>
      )}
    </div>
  );
}
