import { useState } from 'react';
import { useI18n } from '../i18n/useT';
import { ActionRow, Row } from '../settings/controls';
import { forgetAll, forgetFact, readJournal } from './journal';

/**
 * Settings › AI › Ask ZOOD › What Ask ZOOD remembers: the facts the person
 * asked it to keep, each with Forget, and Forget everything for those and
 * the earlier conversations (`journal.ts`). Nothing here leaves the computer.
 */
export function AskMemory() {
  const { t } = useI18n();
  const [journal, setJournal] = useState(() => readJournal());
  const refresh = () => setJournal(readJournal());
  return (
    <>
      <h4 className="prefs-subhead">{t('ask.memory.title')}</h4>
      <p className="tool-panel-note">{t('ask.memory.lead', { count: journal.turns.length })}</p>
      {journal.facts.length === 0 && <p className="tool-panel-note ask-memory-note">{t('ask.memory.empty')}</p>}
      {journal.facts.map((fact) => (
        <Row key={fact.at} label={fact.text}>
          <button
            type="button"
            className="prefs-button"
            onClick={() => {
              forgetFact(fact.at);
              refresh();
            }}
          >
            {t('ask.memory.forget')}
          </button>
        </Row>
      ))}
      {(journal.facts.length > 0 || journal.turns.length > 0) && (
        <ActionRow
          label={t('ask.memory.forgetAll')}
          action={t('ask.memory.forgetAll')}
          danger
          onClick={() => {
            forgetAll();
            refresh();
          }}
        />
      )}
    </>
  );
}
