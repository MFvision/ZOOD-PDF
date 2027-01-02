import { useEffect, useId, useState } from 'react';
import { Check, Eye, EyeOff, Plus, Trash2, X } from 'lucide-react';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/IconButton';
import { useI18n } from '../../i18n/useT';
import type { TKey } from '../../i18n/messages';
import { FindInDocuments } from './FindInDocuments';
import { shown, withLessons } from './learn';
import { untouched } from './mergeWallet';
import { profileStore } from './store';
import type { ProfileHome } from './store';
import { ADDRESS_FIELDS, BANK_FIELDS, DETAIL_SECTIONS, LIMITS, addFact, emptyAddress, emptyBank, isTarget, newProfile, targetWords } from './wallet';
import type { Address, BankAccount, Target, Wallet, WalletProfile } from './wallet';
import { changeTakenOut, forgetWallet, keepTypedWallet, leaveTypedWallet, loadWallet, saveWallet, typeWallet, useTakenOut, useTypedWallet, useWallet, useWalletUnreadable } from './walletState';
import type { TakenOut } from './walletState';
import './wallet.css';

const WHERE: Record<ProfileHome, TKey> = {
  keychain: 'profile.where.keychain',
  browser: 'profile.where.browser',
  memory: 'profile.where.memory',
};

/** A text box; a secret one (an ID, an IBAN) shows dots until its eye is pressed. */
function Field({
  label,
  value,
  dir,
  type = 'text',
  secret,
  onChange,
}: {
  label: string;
  value: string;
  dir: 'ltr' | 'rtl' | 'auto';
  type?: 'text' | 'tel' | 'email' | 'date';
  secret?: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [shown, setShown] = useState(false);
  const hidden = secret && !shown && value !== '';
  // The eye sits beside the box, outside its label: a button of its own.
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="wallet-input">
        <input
          id={id}
          className="text-input"
          type={hidden ? 'password' : type}
          dir={dir}
          autoComplete="off"
          spellCheck={false}
          maxLength={LIMITS.value}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        {secret && value !== '' && (
          <IconButton
            label={t(shown ? 'wallet.hide' : 'wallet.show', { field: label })}
            icon={<Icon of={shown ? EyeOff : Eye} size={14} />}
            pressed={shown}
            onClick={() => setShown((now) => !now)}
          />
        )}
      </span>
    </div>
  );
}

/**
 * Settings › My details: the Wallet's profiles — each with its identity,
 * contact and work details, its addresses and bank accounts, and details of
 * its own — and the Memory the AI may read. Details are kept as they are
 * typed (`typeWallet`), and Save says so; what is taken out can be put back
 * while ZOOD is open, and a whole profile is asked about first. A fact of the Memory is kept the moment it is added
 * or taken out. All of it encrypted where the device keeps secrets.
 */
export function WalletEditor() {
  const { t, lang } = useI18n();
  const me = t('wallet.me');
  const saved = useWallet(me);
  const draft = useTypedWallet();
  const takenOut = useTakenOut();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [note, setNote] = useState<TKey | null>(null);
  const [fact, setFact] = useState('');
  const [askForget, setAskForget] = useState(false);
  const [askRemove, setAskRemove] = useState(false);
  const wallet = draft ?? saved;
  const where = profileStore().where();
  const unreadable = useWalletUnreadable();

  useEffect(() => () => void leaveTypedWallet(), []);

  // Stored and not readable just now: said, with a way to try again and the
  // person's own way out. Never an empty form whose Save would replace them.
  if (!wallet && unreadable)
    return (
      <div className="profile-editor wallet" data-wallet="unreadable">
        <p className="tool-panel-note" role="alert">
          {t('failure.detailsRead')}
        </p>
        {note && (
          <p className="tool-panel-note" role="status">
            {t(note)}
          </p>
        )}
        <div className="tool-actions">
          <button type="button" className="prefs-button" onClick={() => void loadWallet(me).catch(() => undefined)}>
            {t('failure.tryAgain')}
          </button>
          <IconButton label={t('wallet.forget')} icon={<Icon of={Trash2} />} showLabel onClick={() => setAskForget(true)} />
        </div>
        <ConfirmDialog
          open={askForget}
          title={t('wallet.forget')}
          body={t('wallet.forgetConfirm')}
          action={t('prefs.delete')}
          onCancel={() => setAskForget(false)}
          onConfirm={() => {
            setAskForget(false);
            void forgetWallet(me).catch(() => setNote('profile.failed'));
          }}
        />
      </div>
    );
  if (!wallet) return <p className="tool-panel-note">{t('profile.loading')}</p>;
  const profile = wallet.profiles.find((one) => one.id === chosenId) ?? wallet.profiles[0]!;

  const edit = (next: Wallet) => {
    typeWallet(next);
    setNote(null);
  };
  const editProfile = (change: (p: WalletProfile) => WalletProfile) =>
    edit({ ...wallet, profiles: wallet.profiles.map((one) => (one.id === profile.id ? change(one) : one)) });
  const editList = <K extends 'addresses' | 'banks'>(key: K, index: number, item: WalletProfile[K][number]) =>
    editProfile((p) => ({ ...p, [key]: p[key].map((one, i) => (i === index ? item : one)) }));

  /** Takes one thing out, to be put back where it was for as long as ZOOD is open. */
  const takeOut = (where: TakenOut['where'], without: Wallet, back: TakenOut['back'], name = '') => {
    edit(without);
    changeTakenOut((list) => [...list, { where, back, name, profile: profile.id }]);
  };
  const takeOutItem = (key: 'addresses' | 'banks' | 'custom', index: number) => {
    const item = profile[key][index];
    const change = (w: Wallet, to: (list: unknown[]) => unknown[]): Wallet => ({ ...w, profiles: w.profiles.map((one) => (one.id === profile.id ? { ...one, [key]: to(one[key]) } : one)) });
    takeOut(
      key,
      change(wallet, (list) => list.filter((_, i) => i !== index)),
      (w) => change(w, (list) => [...list.slice(0, index), item, ...list.slice(index)]),
      item && 'label' in item ? item.label : '',
    );
  };
  const removeProfile = () => {
    const at = wallet.profiles.indexOf(profile);
    takeOut(
      'profiles',
      { ...wallet, profiles: wallet.profiles.filter((one) => one.id !== profile.id) },
      // There already when another window, which had changed it, kept it.
      (w) => (w.profiles.some((one) => one.id === profile.id) ? w : { ...w, profiles: [...w.profiles.slice(0, at), profile, ...w.profiles.slice(at)] }),
      profile.name,
    );
    setChosenId(null);
  };
  /** Each part has its own line, for the last thing taken out of it; once that is back, the one before. */
  const putBack = (where: TakenOut['where']) => {
    const gone = takenOut.filter((one) => one.where === where && (where === 'profiles' || one.profile === profile.id)).at(-1);
    if (!gone) return null;
    // Full again since: one more would be cut off as it is stored.
    const full = (where === 'profiles' ? wallet.profiles : profile[where]).length >= LIMITS[where];
    return (
      <p className="tool-panel-note wallet-gone" role="status">
        <span>{gone.name ? t('wallet.gone.named', { name: gone.name }) : t('wallet.gone')}</span>
        <button
          type="button"
          className="prefs-button"
          disabled={full}
          onClick={() => {
            edit(gone.back(wallet));
            setChosenId(gone.profile);
            changeTakenOut((list) => list.filter((one) => one !== gone));
          }}
        >
          {t('edit.undo')}
        </button>
      </p>
    );
  };

  const save = async () => {
    const kept = await keepTypedWallet();
    if (kept) typeWallet(null);
    setNote(kept ? 'profile.saved' : 'profile.failed');
  };
  /** A Memory change is kept at once, on top of what is saved; what is being typed follows it. */
  const keepMemory = async (change: (w: Wallet) => Wallet) => {
    if (!saved) return;
    try {
      await saveWallet(change(saved));
    } catch {
      setNote('profile.failed');
    }
  };
  const forget = async () => {
    try {
      await forgetWallet(me);
      setChosenId(null);
      setNote('profile.forgotten');
    } catch {
      setNote('profile.failed');
    }
  };

  /** A learnt key as the person reads it: a detail by its name, a label as the form wrote it. */
  const learnedName = (key: string) => (key.startsWith('@') && isTarget(key.slice(1)) ? targetWords(key.slice(1) as Target, lang) : key);

  return (
    <div className="profile-editor wallet">
      <p className="tool-panel-note">{t('wallet.intro')}</p>
      <p className="tool-panel-note">{t('learn.help')}</p>
      <FindInDocuments
        profile={profile}
        onSave={async (lessons) => {
          if (!saved) return false;
          // Kept at once, on top of what is saved; what is being typed follows it.
          try {
            await saveWallet(withLessons(saved, profile.id, lessons));
            return true;
          } catch {
            setNote('profile.failed');
            return false;
          }
        }}
      />

      <div className="wallet-profiles" role="tablist" aria-label={t('wallet.profiles')}>
        {wallet.profiles.map((one) => (
          <button key={one.id} type="button" role="tab" aria-selected={one.id === profile.id} className="wallet-profile-tab" onClick={() => setChosenId(one.id)}>
            <bdi>{one.name}</bdi>
          </button>
        ))}
        <IconButton
          label={t('wallet.addProfile')}
          icon={<Icon of={Plus} size={14} />}
          showLabel
          disabled={wallet.profiles.length >= LIMITS.profiles}
          onClick={() => {
            const added = newProfile(t('wallet.newProfile', { n: wallet.profiles.length + 1 }));
            edit({ ...wallet, profiles: [...wallet.profiles, added] });
            setChosenId(added.id);
          }}
        />
      </div>

      <div className="wallet-profile-head">
        <label className="field">
          <span>{t('wallet.profileName')}</span>
          <input className="text-input" dir="auto" maxLength={LIMITS.name} value={profile.name} onChange={(event) => editProfile((p) => ({ ...p, name: event.target.value }))} />
        </label>
        {wallet.profiles.length > 1 && (
          <IconButton
            label={t('wallet.removeProfile', { name: profile.name })}
            icon={<Icon of={Trash2} size={14} />}
            showLabel
            onClick={() => (untouched(profile) ? removeProfile() : setAskRemove(true))}
          />
        )}
        <ConfirmDialog
          open={askRemove}
          title={t('wallet.removeProfile', { name: profile.name })}
          body={t('wallet.removeProfileConfirm')}
          action={t('prefs.delete')}
          undoable
          onCancel={() => setAskRemove(false)}
          onConfirm={() => {
            setAskRemove(false);
            removeProfile();
          }}
        />
      </div>
      {putBack('profiles')}

      {DETAIL_SECTIONS.map((section) => (
        <fieldset key={section.title} className="wallet-section">
          <legend>{t(section.title)}</legend>
          <div className="profile-fields">
            {section.fields.map((field) => (
              <Field
                key={field.key}
                label={t(field.label)}
                value={profile.details[field.key]}
                dir={field.dir}
                type={field.type}
                secret={field.secret}
                onChange={(value) => editProfile((p) => ({ ...p, details: { ...p.details, [field.key]: value } }))}
              />
            ))}
          </div>
        </fieldset>
      ))}

      <fieldset className="wallet-section">
        <legend>{t('wallet.addresses')}</legend>
        {profile.addresses.map((address, index) => (
          <div key={index} className="wallet-item">
            <div className="wallet-item-head">
              <input
                className="text-input"
                dir="auto"
                aria-label={t('wallet.itemLabel')}
                placeholder={t('wallet.addressLabelHint')}
                maxLength={LIMITS.name}
                value={address.label}
                onChange={(event) => editList('addresses', index, { ...address, label: event.target.value })}
              />
              <IconButton label={t('wallet.removeAddress')} icon={<Icon of={X} size={14} />} onClick={() => takeOutItem('addresses', index)} />
            </div>
            <div className="profile-fields">
              {ADDRESS_FIELDS.map((field) => (
                <Field key={field.key} label={t(field.label)} value={address[field.key]} dir={field.dir} onChange={(value) => editList('addresses', index, { ...address, [field.key]: value } as Address)} />
              ))}
            </div>
          </div>
        ))}
        {putBack('addresses')}
        <IconButton
          label={t('wallet.addAddress')}
          icon={<Icon of={Plus} size={14} />}
          showLabel
          disabled={profile.addresses.length >= LIMITS.addresses}
          onClick={() => editProfile((p) => ({ ...p, addresses: [...p.addresses, emptyAddress()] }))}
        />
      </fieldset>

      <fieldset className="wallet-section">
        <legend>{t('wallet.banks')}</legend>
        {profile.banks.map((bank, index) => (
          <div key={index} className="wallet-item">
            <div className="wallet-item-head">
              <input
                className="text-input"
                dir="auto"
                aria-label={t('wallet.itemLabel')}
                placeholder={t('wallet.bankLabelHint')}
                maxLength={LIMITS.name}
                value={bank.label}
                onChange={(event) => editList('banks', index, { ...bank, label: event.target.value })}
              />
              <IconButton label={t('wallet.removeBank')} icon={<Icon of={X} size={14} />} onClick={() => takeOutItem('banks', index)} />
            </div>
            <div className="profile-fields">
              {BANK_FIELDS.map((field) => (
                <Field key={field.key} label={t(field.label)} value={bank[field.key]} dir={field.dir} secret={field.secret} onChange={(value) => editList('banks', index, { ...bank, [field.key]: value } as BankAccount)} />
              ))}
            </div>
          </div>
        ))}
        {putBack('banks')}
        <IconButton
          label={t('wallet.addBank')}
          icon={<Icon of={Plus} size={14} />}
          showLabel
          disabled={profile.banks.length >= LIMITS.banks}
          onClick={() => editProfile((p) => ({ ...p, banks: [...p.banks, emptyBank()] }))}
        />
      </fieldset>

      <fieldset className="wallet-section">
        <legend>{t('wallet.custom')}</legend>
        {profile.custom.map((custom, index) => (
          <div key={index} className="wallet-custom">
            <input
              className="text-input"
              dir="auto"
              aria-label={t('wallet.customLabel')}
              placeholder={t('wallet.customLabelHint')}
              maxLength={LIMITS.name}
              value={custom.label}
              onChange={(event) => editProfile((p) => ({ ...p, custom: p.custom.map((one, i) => (i === index ? { ...one, label: event.target.value } : one)) }))}
            />
            <input
              className="text-input"
              dir="auto"
              aria-label={t('wallet.customValue', { label: custom.label || t('wallet.customLabel') })}
              maxLength={LIMITS.value}
              value={custom.value}
              onChange={(event) => editProfile((p) => ({ ...p, custom: p.custom.map((one, i) => (i === index ? { ...one, value: event.target.value } : one)) }))}
            />
            <IconButton label={t('wallet.removeCustom')} icon={<Icon of={X} size={14} />} onClick={() => takeOutItem('custom', index)} />
          </div>
        ))}
        {putBack('custom')}
        <IconButton
          label={t('wallet.addCustom')}
          icon={<Icon of={Plus} size={14} />}
          showLabel
          disabled={profile.custom.length >= LIMITS.custom}
          onClick={() => editProfile((p) => ({ ...p, custom: [...p.custom, { label: '', value: '' }] }))}
        />
      </fieldset>

      <p className="tool-panel-note">{t(WHERE[where])}</p>
      <div className="tool-actions">
        <IconButton label={t('profile.save')} icon={<Icon of={Check} />} showLabel variant="primary" disabled={!draft} onClick={() => void save()} />
      </div>
      {note && (
        <p className="tool-panel-note" role="status">
          {t(note)}
        </p>
      )}

      <h3>{t('memory.title')}</h3>
      <p className="tool-panel-note">{t('memory.intro')}</p>
      <label className="wallet-switch">
        <input type="checkbox" role="switch" className="switch" checked={wallet.memoryOn} onChange={(event) => void keepMemory((w) => ({ ...w, memoryOn: event.target.checked }))} />
        <span>{t('memory.on')}</span>
      </label>
      <label className="wallet-switch">
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={wallet.memoryToCloud}
          disabled={!wallet.memoryOn}
          onChange={(event) => void keepMemory((w) => ({ ...w, memoryToCloud: event.target.checked }))}
        />
        <span>{t('memory.toCloud')}</span>
      </label>
      {wallet.memory.length === 0 ? (
        <p className="tool-panel-note">{t('memory.empty')}</p>
      ) : (
        <ul className="wallet-facts" aria-label={t('memory.title')}>
          {wallet.memory.map((one) => (
            <li key={one.id}>
              <span dir="auto">{one.text}</span>
              <span className="wallet-fact-source">{t(`memory.from.${one.source}`)}</span>
              <IconButton label={t('memory.remove', { fact: one.text })} icon={<Icon of={X} size={14} />} onClick={() => void keepMemory((w) => ({ ...w, memory: w.memory.filter((f) => f.id !== one.id) }))} />
            </li>
          ))}
        </ul>
      )}
      <form noValidate
        className="wallet-custom"
        onSubmit={(event) => {
          event.preventDefault();
          if (!fact.trim()) return;
          void keepMemory((w) => addFact(w, fact, 'typed')).then(() => setFact(''));
        }}
      >
        <input className="text-input" dir="auto" maxLength={LIMITS.fact} aria-label={t('memory.add')} placeholder={t('memory.addHint')} value={fact} onChange={(event) => setFact(event.target.value)} />
        <IconButton label={t('memory.add')} icon={<Icon of={Plus} size={14} />} showLabel type="submit" disabled={!fact.trim() || wallet.memory.length >= LIMITS.memory} />
      </form>

      <h3>{t('learn.section')}</h3>
      <p className="tool-panel-note">{t('learn.section.intro')}</p>
      <label className="wallet-switch">
        <input type="checkbox" role="switch" className="switch" checked={wallet.learnOn} onChange={(event) => void keepMemory((w) => ({ ...w, learnOn: event.target.checked }))} />
        <span>{t('learn.on')}</span>
      </label>
      {Object.keys(wallet.history).length > 0 && (
        <>
          <h4>{t('learn.suggest')}</h4>
          <ul className="wallet-facts" aria-label={t('learn.suggest')}>
            {Object.entries(wallet.history).flatMap(([key, values]) =>
              values.map((value) => {
                const name = learnedName(key);
                return (
                  <li key={`${key}|${value}`}>
                    <span dir="auto">{name}</span>
                    <bdi className="wallet-fact-source" dir="auto">
                      {key.startsWith('@') && isTarget(key.slice(1)) ? shown(key.slice(1) as Target, value) : value}
                    </bdi>
                    <IconButton
                      label={t('learn.history.remove', { field: name })}
                      icon={<Icon of={X} size={14} />}
                      onClick={() =>
                        void keepMemory((w) => {
                          const left = (w.history[key] ?? []).filter((one) => one !== value);
                          const { [key]: _gone, ...others } = w.history;
                          return { ...w, history: left.length > 0 ? { ...others, [key]: left } : others };
                        })
                      }
                    />
                  </li>
                );
              }),
            )}
          </ul>
        </>
      )}
      {wallet.never.length > 0 && (
        <>
          <h4>{t('learn.never.title')}</h4>
          <ul className="wallet-facts" aria-label={t('learn.never.title')}>
            {wallet.never.map((key) => (
              <li key={key}>
                <span dir="auto">{learnedName(key)}</span>
                <IconButton label={t('learn.never.remove', { field: learnedName(key) })} icon={<Icon of={X} size={14} />} onClick={() => void keepMemory((w) => ({ ...w, never: w.never.filter((one) => one !== key) }))} />
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="tool-actions">
        <IconButton label={t('wallet.forget')} icon={<Icon of={Trash2} />} showLabel onClick={() => setAskForget(true)} />
      </div>
      <ConfirmDialog
        open={askForget}
        title={t('wallet.forget')}
        body={t('wallet.forgetConfirm')}
        action={t('prefs.delete')}
        onCancel={() => setAskForget(false)}
        onConfirm={() => {
          setAskForget(false);
          void forget();
        }}
      />
    </div>
  );
}
