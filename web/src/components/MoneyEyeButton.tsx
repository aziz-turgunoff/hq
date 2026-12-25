// The eye button on the Money page: one tap hides every amount in the app, one tap shows them again.
// Toggle button: a fixed name ("Hide amounts") and aria-pressed for the state; the icon shows what is on screen now.
// It hides amounts from people looking at the screen. It does not encrypt anything, and the text says no more.
import { t } from '../i18n';
import { useMoneyHidden } from '../lib/useMoneyHidden';
import { IconButton } from '../ui';

export function MoneyEyeButton() {
  const [hidden, setHidden] = useMoneyHidden();
  return <IconButton icon={hidden ? 'eyeOff' : 'eye'} label={t('money.hideAmounts')} variant="filled" aria-pressed={hidden} onClick={() => setHidden(!hidden)} />;
}
