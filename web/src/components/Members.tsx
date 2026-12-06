// Project members (spec §4): the owner sets co-founders and members; a co-founder adds and
// removes plain members only, choosing from people already in HQ (people_basic: names only).
// Mirrors the project_members insert/delete policies (lib/tasks.ts memberRoleChoices,
// canRemoveMember). Removing is immediate with Undo, which puts the same role back.
import { useEffect, useMemo, useState } from 'react';
import type { MemberRole, Uuid } from '../../../shared/types';
import { t } from '../i18n';
import { DataError, setMember, type BoardProject, type PersonBasic } from '../lib/data';
import { canRemoveMember, memberRoleChoices, type Viewer } from '../lib/tasks';
import { haptic } from '../lib/telegram';
import { Avatar, Button, IconButton, ListGroup, ListRow, SegmentedControl, Select, Sheet, useToast } from '../ui';

export interface MembersProps {
  project: BoardProject;
  viewer: Viewer | null;
  people: PersonBasic[];
  names: Map<string, string>;
  /** After a change was written: the page reloads the project. */
  onChanged: () => void;
  /** Wraps a write so the page holds its loads until it lands. */
  mutate: <T>(fn: () => Promise<T>) => Promise<T>;
}

const ROLE_KEY = { cofounder: 'members.cofounder', member: 'members.member' } as const;

/** What a failed member write says: 'partial' means the person lost their place (setMember). */
function memberError(e: unknown, name: string): string {
  return e instanceof DataError && e.code === 'partial' ? t('members.partial', { name }) : t('members.failed');
}

export function Members({ project, viewer, people, names, onChanged, mutate }: MembersProps) {
  const toast = useToast();
  const choices = memberRoleChoices(viewer, project.members);
  const [adding, setAdding] = useState(false);
  const [person, setPerson] = useState('');
  const [role, setRole] = useState<MemberRole>('member');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!adding) return;
    setPerson('');
    setRole(choices.includes('member') ? 'member' : choices[0]);
    setSaving(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adding]);

  // Co-founders first, then members, by name.
  const rows = useMemo(
    () =>
      [...project.members].sort(
        (a, b) => (a.role === b.role ? (names.get(a.person_id) ?? '').localeCompare(names.get(b.person_id) ?? '') : a.role === 'cofounder' ? -1 : 1),
      ),
    [project.members, names],
  );
  const taken = new Set(project.members.map((m) => m.person_id));
  const candidates = people.filter((p) => !taken.has(p.id) && p.id !== viewer?.id).sort((a, b) => a.name.localeCompare(b.name));

  async function add() {
    if (!person || saving) return;
    setSaving(true);
    setError(null);
    try {
      await mutate(() => setMember(project.id, person, role));
      haptic('success');
      setAdding(false);
      onChanged();
    } catch (e) {
      setError(memberError(e, names.get(person) ?? ''));
      haptic('error');
      onChanged(); // after a partial failure the member list changed
    } finally {
      setSaving(false);
    }
  }

  function remove(personId: Uuid, was: MemberRole) {
    const name = names.get(personId) ?? '';
    void mutate(() => setMember(project.id, personId, null))
      .then(() => {
        haptic('success');
        onChanged();
        toast.show({
          message: t('members.removed', { name }),
          icon: 'people',
          duration: 5000,
          action: {
            label: t('common.undo'),
            onAction: () =>
              void mutate(() => setMember(project.id, personId, was))
                .then(onChanged)
                .catch((e) => {
                  toast.show({ message: memberError(e, name), tone: 'error', icon: 'alert' });
                  onChanged();
                }),
          },
        });
      })
      .catch((e) => {
        haptic('error');
        toast.show({ message: memberError(e, name), tone: 'error', icon: 'alert' });
      });
  }

  return (
    <>
      <ListGroup header={t('members.title')} className="members">
        {rows.length === 0 && <ListRow title={<span className="secondary">{t('members.none')}</span>} />}
        {rows.map((m) => {
          const name = names.get(m.person_id) ?? '…';
          return (
            <ListRow
              key={m.person_id}
              leading={<Avatar name={name} size={30} />}
              title={name}
              subtitle={t(ROLE_KEY[m.role])}
              trailing={
                canRemoveMember(viewer, m.role, project.members) && m.person_id !== viewer?.id ? (
                  <IconButton icon="close" size="sm" label={t('members.remove', { name })} onClick={() => remove(m.person_id, m.role)} />
                ) : undefined
              }
            />
          );
        })}
        {choices.length > 0 && <ListRow icon="plus" iconColor="var(--tint)" title={t('members.add')} onClick={() => setAdding(true)} />}
      </ListGroup>

      <Sheet
        open={adding}
        onClose={() => setAdding(false)}
        title={t('members.add')}
        closeLabel={t('common.close')}
        footer={
          candidates.length > 0 ? (
            <Button size="lg" block loading={saving} disabled={!person} onClick={() => void add()}>
              {t('members.addAction')}
            </Button>
          ) : undefined
        }
      >
        {candidates.length === 0 ? (
          <p className="project-note">{t('members.noOneLeft')}</p>
        ) : (
          <>
            <Select label={t('members.person')} value={person} onChange={(e) => setPerson(e.target.value)} data-autofocus error={error ?? undefined}>
              <option value="" disabled>
                {t('members.pick')}
              </option>
              {candidates.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            {choices.length > 1 ? (
              <div className="field">
                <span className="field-label">{t('members.role')}</span>
                <SegmentedControl<MemberRole>
                  label={t('members.role')}
                  value={role}
                  block
                  options={choices.map((c) => ({ value: c, label: t(ROLE_KEY[c]) }))}
                  onChange={setRole}
                />
                <p className="field-hint">{t('members.cofounderHint')}</p>
              </div>
            ) : (
              <p className="project-note">{t('members.memberHint')}</p>
            )}
          </>
        )}
      </Sheet>
    </>
  );
}
