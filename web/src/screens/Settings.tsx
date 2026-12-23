import { useState } from 'react';
import type { Language } from '../../../shared/types';
import { ToggleRow } from '../components/TaskSheet';
import { t, useLang } from '../i18n';
import { useAuth } from '../lib/auth';
import { MCP_URL } from '../lib/connect';
import { setMyMorningSummary } from '../lib/data';
import { promptInstall, useInstall } from '../lib/install';
import { getTelegram, inTelegram } from '../lib/telegram';
import { Avatar, Button, ListGroup, ListRow, Logo, PageShell, SegmentedControl, Sheet, useToast } from '../ui';

function buildDate(lang: Language): string {
  return new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Tashkent',
  }).format(new Date(__BUILD_TIME__));
}

export function AboutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { lang } = useLang();
  return (
    <Sheet open={open} onClose={onClose} title={t('settings.about')} closeLabel={t('common.close')}>
      <div className="about">
        <Logo size={72} />
        <p className="about-name">{t('app.name')}</p>
        <p className="about-text">{t('settings.aboutText')}</p>
      </div>
      <ListGroup>
        <ListRow title={t('settings.version')} detail={__APP_VERSION__} />
        <ListRow title={t('settings.build')} detail={__APP_BUILD__} />
        <ListRow title={t('settings.built')} detail={buildDate(lang)} />
      </ListGroup>
    </Sheet>
  );
}

export default function Settings() {
  const { me, signOut, refreshMe } = useAuth();
  const { lang, setLang } = useLang();
  const { canInstall, installed } = useInstall();
  const toast = useToast();
  const [about, setAbout] = useState(false);
  // The switch shows the pick at once; a failed save puts it back.
  const [morning, setMorning] = useState<boolean | null>(null);
  const morningOn = morning ?? !!me?.morning_summary;

  async function toggleMorning(on: boolean) {
    setMorning(on);
    // Inside the Mini App, let the bot write to this chat (a person who never pressed Start).
    if (on) getTelegram()?.requestWriteAccess?.();
    try {
      await setMyMorningSummary(on);
      toast.show({ message: t(on ? 'settings.morningOn' : 'settings.morningOff'), icon: 'check' });
      await refreshMe();
    } catch {
      setMorning(!on);
      toast.show({ message: t('settings.morningSaveFailed'), tone: 'error', icon: 'alert' });
    }
  }

  async function copyMcpUrl() {
    try {
      await navigator.clipboard.writeText(MCP_URL);
      toast.show({ message: t('connect.copied'), icon: 'check' });
    } catch {
      toast.show({ message: t('connect.copyFailed'), tone: 'error', icon: 'alert' });
    }
  }

  async function pick(l: Language) {
    const ok = await setLang(l);
    if (!ok) {
      toast.show({
        message: t('settings.langSaveFailed'),
        tone: 'error',
        icon: 'alert',
        action: { label: t('common.retry'), onAction: () => void pick(l) },
      });
    }
  }

  return (
    <PageShell title={t('nav.settings')}>
      {me && (
        <ListGroup>
          <ListRow
            leading={<Avatar name={me.name} size={44} />}
            title={<span className="t-headline">{me.name}</span>}
            subtitle={`@${me.telegram_username}`}
          />
        </ListGroup>
      )}

      <ListGroup footer={t('settings.languageHint')}>
        <ListRow
          icon="globe"
          iconColor="#007aff"
          title={t('settings.language')}
          trailing={
            <span className="settings-lang">
              <SegmentedControl<Language>
                label={t('settings.language')}
                value={lang}
                onChange={(l) => void pick(l)}
                options={[
                  { value: 'ru', label: 'RU' },
                  { value: 'en', label: 'EN' },
                ]}
                size="sm"
                block
              />
            </span>
          }
        />
      </ListGroup>

      <ListGroup footer={t('settings.morningHint')}>
        <ToggleRow label={t('settings.morning')} checked={morningOn} disabled={!me} onChange={(v) => void toggleMorning(v)} />
      </ListGroup>

      {/* Hosted MCP connector: everyone in HQ can add it to their own AI app (lib/connect.ts). */}
      <ListGroup header={t('connect.title')} footer={t('connect.hint')}>
        <ListRow
          title={<span className="connect-url">{MCP_URL}</span>}
          trailing={
            <Button variant="secondary" size="sm" onClick={() => void copyMcpUrl()}>
              {t('connect.copy')}
            </Button>
          }
        />
      </ListGroup>

      {/* Theme follows the phone (prefers-color-scheme; Telegram's scheme inside the Mini App). */}
      <ListGroup footer={t('settings.appearanceHint')}>
        <ListRow icon="appearance" iconColor="#5856d6" title={t('settings.appearance')} detail={t('settings.appearanceAuto')} />
      </ListGroup>

      {canInstall && !installed && !inTelegram() && (
        <ListGroup footer={t('settings.installHint')}>
          <ListRow icon="install" iconColor="#34c759" title={t('settings.install')} chevron onClick={() => void promptInstall()} />
        </ListGroup>
      )}

      <ListGroup>
        <ListRow icon="info" iconColor="#8e8e93" title={t('settings.about')} detail={__APP_VERSION__} chevron onClick={() => setAbout(true)} />
      </ListGroup>

      <ListGroup>
        <ListRow title={t('settings.signOut')} destructive center onClick={() => void signOut()} />
      </ListGroup>

      <AboutSheet open={about} onClose={() => setAbout(false)} />
    </PageShell>
  );
}
