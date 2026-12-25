// Component reference at #/gallery (signed in, not in the nav). Loaded lazily; no data access.
// A living spec for Tasks 7–10: every shared component in its states, in the current theme.
import { useState } from 'react';
import { t } from '../i18n';
import {
  Avatar,
  Button,
  Card,
  Chip,
  EmptyState,
  Icon,
  IconButton,
  ListGroup,
  ListRow,
  PageShell,
  SegmentedControl,
  Select,
  Sheet,
  Skeleton,
  SkeletonText,
  Spinner,
  Tag,
  TextArea,
  TextField,
  useToast,
  type IconName,
} from '../ui';
import { stageColor, stageLabel } from '../lib/stages';

const ICONS: IconName[] = [
  'today', 'board', 'money', 'people', 'settings', 'plus', 'close', 'check', 'chevronRight', 'chevronLeft',
  'chevronDown', 'globe', 'install', 'signOut', 'info', 'alert', 'refresh', 'telegram', 'person', 'trash',
  'undo', 'offline', 'search', 'calendar', 'flag', 'clock', 'eye', 'eyeOff',
];

export default function Gallery() {
  const toast = useToast();
  const [sheet, setSheet] = useState(false);
  const [seg, setSeg] = useState<'all' | 'shared' | 'mine'>('all');
  const [chip, setChip] = useState('tech');
  const [title, setTitle] = useState('');

  return (
    <PageShell title="UI" subtitle="HQ360 components" actions={<IconButton icon="plus" label="Open sheet" onClick={() => setSheet(true)} />}>
      <h2 className="gallery-h">Buttons</h2>
      <div className="gallery-row">
        <Button>Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="plain">Plain</Button>
        <Button variant="destructive" icon="trash">Delete</Button>
        <Button loading>Saving</Button>
        <Button size="sm" variant="secondary" icon="plus">Small</Button>
        <IconButton icon="plus" label="Add" variant="tinted" />
        <IconButton icon="close" label="Close" variant="filled" size="sm" />
        <Spinner />
      </div>

      <h2 className="gallery-h">Segmented, chips, tags</h2>
      <div className="gallery-row">
        <SegmentedControl
          label="Filter"
          value={seg}
          onChange={setSeg}
          options={[
            { value: 'all', label: 'All' },
            { value: 'shared', label: 'Shared' },
            { value: 'mine', label: 'Mine' },
          ]}
        />
      </div>
      <div className="gallery-row">
        {['tech', 'marketing', 'sales', 'design'].map((a) => (
          <Chip key={a} selected={chip === a} onClick={() => setChip(a)}>
            {a}
          </Chip>
        ))}
      </div>
      <div className="gallery-row">
        <Tag>Neutral</Tag>
        <Tag tone="tint">Money</Tag>
        <Tag tone="success">Done</Tag>
        <Tag tone="warning">Due soon</Tag>
        <Tag tone="destructive">Overdue</Tag>
        <Tag dot={stageColor('paying')}>{stageLabel('paying')}</Tag>
      </div>

      <h2 className="gallery-h">Lists and cards</h2>
      <ListGroup header="Group" footer="Footer text explains the group.">
        <ListRow icon="people" iconColor="#5856d6" title="With icon and chevron" chevron onClick={() => undefined} />
        <ListRow leading={<Avatar name="Islom Karimov" />} title="Islom Karimov" subtitle="@islom" detail="Co-founder" />
        <ListRow title="Destructive row" destructive center onClick={() => undefined} />
      </ListGroup>
      <Card>
        <p className="t-headline">Card</p>
        <p className="t-subhead secondary">A surface with a hairline shadow.</p>
      </Card>

      <h2 className="gallery-h">Feedback</h2>
      <div className="gallery-row">
        <Button
          variant="secondary"
          icon="trash"
          onClick={() =>
            toast.show({ message: 'Task deleted', action: { label: 'Undo', onAction: () => undefined } })
          }
        >
          Toast with Undo
        </Button>
        <Button variant="secondary" onClick={() => setSheet(true)}>
          Open sheet
        </Button>
      </div>
      <Card>
        <SkeletonText lines={3} />
        <div style={{ height: 12 }} />
        <Skeleton height={44} radius={10} />
      </Card>
      <EmptyState icon="board" title="Empty state" message="One plain line about what will appear here." compact />

      <h2 className="gallery-h">Avatars</h2>
      <div className="gallery-row">
        {['Azizbek Turgunov', 'Islom', 'Baha Uz', 'Sardor'].map((n, i) => (
          <Avatar key={n} name={n} size={28 + i * 8} />
        ))}
      </div>

      <h2 className="gallery-h">Icons</h2>
      <div className="gallery-icons">
        {ICONS.map((n) => (
          <span key={n} className="gallery-icon">
            <Icon name={n} />
            {n}
          </span>
        ))}
      </div>

      <Sheet
        open={sheet}
        onClose={() => setSheet(false)}
        title="New task"
        headerLeading={
          <Button variant="plain" size="sm" onClick={() => setSheet(false)}>
            {t('common.cancel')}
          </Button>
        }
        headerTrailing={
          <Button variant="plain" size="sm" disabled={!title.trim()} onClick={() => setSheet(false)}>
            {t('common.done')}
          </Button>
        }
      >
        <TextField label="Title" placeholder="What needs doing?" value={title} onChange={(e) => setTitle(e.target.value)} data-autofocus />
        <TextArea label="Notes" placeholder="Optional" rows={3} />
        <Select label="Area" defaultValue="tech">
          <option value="tech">Tech</option>
          <option value="marketing">Marketing</option>
          <option value="sales">Sales</option>
        </Select>
        <TextField label="Due" type="date" error={title === 'x' ? 'Pick a date' : undefined} />
      </Sheet>
    </PageShell>
  );
}
