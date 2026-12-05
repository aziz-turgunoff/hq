import { t, type TKey } from '../i18n';

// Stand-in until each screen's own task lands (Board, Today, Money, People).
export default function Placeholder({ titleKey }: { titleKey: TKey }) {
  return (
    <section className="screen">
      <h2>{t(titleKey)}</h2>
      <p className="muted">{t('common.comingSoon')}</p>
    </section>
  );
}
