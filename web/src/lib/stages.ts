// Stage names and colours, shared by the board, the project sheet and the gallery.
import type { Stage } from '../../../shared/types';
import { t, type TKey } from '../i18n';

export const stageLabel = (s: Stage) => t(`stage.${s}` as TKey);
export const stageColor = (s: Stage) => `var(--stage-${s})`;
