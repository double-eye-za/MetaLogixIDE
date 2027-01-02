/** Asks in which company a new project belongs, and only when there is more than one answer. */
import { useCallback, useId, useState } from 'react';
import { api } from '@renderer/api';
import type { MetaprojectCompany } from '@shared/metaproject-contract';
import { failureCopy, mpButton, mpInput } from './messages';
import { useMetaprojectSession } from './session';
import { useLoad, type Load } from './useAssignment';

/** Loads the companies while a create form is open. `ready` is false only while the person still has to choose. */
export function useCompanyChoice(open: boolean) {
  const { snapshot } = useMetaprojectSession();
  const [selected, select] = useState('');
  const epoch = open && snapshot?.phase === 'signed-in' ? snapshot.epoch : null;
  const load = useCallback(async (): Promise<Load<MetaprojectCompany[]>> => {
    if (epoch === null) return { kind: 'loading' };
    const result = await api.invoke('metaproject:assignment-companies', { epoch });
    if (!result.ok) return { kind: 'error', reason: result.reason };
    return result.value.epoch === epoch ? { kind: 'loaded', value: result.value.companies } : { kind: 'error', reason: 'stale' };
  }, [epoch]);
  const { state, reload } = useLoad(epoch === null ? null : String(epoch), load);
  const companies = state.kind === 'loaded' && state.value.length > 1 ? state.value : [];
  const company = companies.find(({ id }) => id === selected)?.id;
  return { state, reload, companies, company, select, ready: state.kind !== 'loading' && (companies.length === 0 || company !== undefined) };
}

export function CompanyChoice({ choice, disabled }: { choice: ReturnType<typeof useCompanyChoice>; disabled?: boolean }) {
  const id = useId();
  const { state, reload, companies, company, select } = choice;
  if (state.kind === 'error') return <p role="status">Could not load your companies. {failureCopy[state.reason]} <button type="button" className={mpButton} onClick={reload}>Retry companies</button></p>;
  if (!companies.length) return null;
  return <div className="space-y-1">
    <label htmlFor={id}>Company</label>
    <select id={id} data-testid="mp-company-select" className={mpInput} value={company ?? ''} disabled={disabled} onChange={(e) => select(e.target.value)}>
      <option value="">Choose a company</option>
      {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  </div>;
}
