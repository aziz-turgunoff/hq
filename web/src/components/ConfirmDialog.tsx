import { t } from '../i18n';
import { Button, Sheet } from '../ui';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * A small destructive confirmation built on Sheet: a bottom sheet on phones, a dialog on laptops.
 * Focus starts on Cancel, so Enter never deletes by accident.
 */
export function ConfirmDialog({ open, title, message, confirmLabel, onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <Sheet open={open} onClose={onCancel} title={title} headerTrailing={null}>
      <p className="confirm-text">{message}</p>
      <div className="confirm-actions">
        <Button variant="destructive" size="lg" block onClick={onConfirm}>
          {confirmLabel}
        </Button>
        <Button variant="secondary" size="lg" block onClick={onCancel} data-autofocus>
          {t('common.cancel')}
        </Button>
      </div>
    </Sheet>
  );
}
