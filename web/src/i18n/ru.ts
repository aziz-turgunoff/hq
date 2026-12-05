import type { en } from './en';

export const ru: Record<keyof typeof en, string> = {
  'app.name': 'HQ360',
  'nav.today': 'Сегодня',
  'nav.board': 'Доска',
  'nav.money': 'Деньги',
  'nav.people': 'Люди',
  'nav.settings': 'Настройки',

  'login.title': 'Вход в HQ360',
  'login.subtitle': 'Проекты, задачи и деньги в одном месте.',
  'login.invite': 'Доступ только по приглашению.',
  'login.hello': 'Добро пожаловать, {name}',
  'login.notInvited': 'У вас пока нет приглашения. Попросите Азизбека добавить ваш Telegram-ник.',
  'login.failed': 'Не удалось войти. Попробуйте ещё раз.',
  'login.signingIn': 'Входим…',
  'login.signingInTelegram': 'Входим через Telegram…',
  'login.continueTelegram': 'Продолжить с Telegram',

  'offline.banner': 'Нет сети. Изменения не сохранятся, пока вы не подключитесь.',

  'common.loading': 'Загрузка…',
  'common.retry': 'Повторить',
  'common.close': 'Закрыть',
  'common.done': 'Готово',
  'common.cancel': 'Отмена',

  'today.emptyTitle': 'На сегодня пусто',
  'today.emptyText': 'Здесь появятся три главные задачи, чего вы ждёте от других и цель месяца.',

  'board.emptyHint': 'Ваши проекты по этапам.',
  'board.emptyFoot': 'Проектов пока нет. Добавленные или импортированные проекты появятся в своём этапе.',
  'board.noProjects': 'Нет проектов',

  'money.emptyTitle': 'Пока нет записей',
  'money.emptyText': 'Здесь появятся расходы и доходы по проектам и личные, в сумах и долларах.',

  'people.emptyTitle': 'Пока никого нет',
  'people.emptyText': 'Здесь появятся люди, которых вы пригласите по Telegram-нику, и их открытые задачи.',

  'stage.review': 'К разбору',
  'stage.idea': 'Идея',
  'stage.building': 'Делаем',
  'stage.pilot': 'Пилот',
  'stage.paying': 'Платят',
  'stage.scaling': 'Растём',
  'stage.paused': 'На паузе',
  'stage.done': 'Готово',

  'settings.language': 'Язык',
  'settings.languageHint': 'Названия задач и заметки остаются такими, как вы их написали.',
  'settings.langSaveFailed': 'Не удалось сохранить язык.',
  'settings.signOut': 'Выйти',
  'settings.install': 'Установить приложение',
  'settings.installHint': 'HQ360 появится на главном экране и будет открываться как приложение.',
  'settings.installed': 'Приложение установлено',
  'settings.about': 'О HQ360',
  'settings.aboutText': 'Личный командный центр: проекты, задачи для друзей и деньги.',
  'settings.version': 'Версия',
  'settings.build': 'Сборка',
  'settings.built': 'Дата сборки',

  'state.notInvitedTitle': 'Нет приглашения',
  'state.notInvitedText': 'Вы вошли, но у этого аккаунта нет доступа к HQ360. Попросите Азизбека добавить ваш Telegram-ник.',
  'state.profileErrorTitle': 'Не удалось загрузить профиль',
  'state.profileErrorText': 'Проверьте подключение и попробуйте ещё раз.',
  'state.refreshFailed': 'Не удалось обновить профиль.',
  'state.configTitle': 'Сборка не настроена',
  'state.configText': 'В этой сборке нет ключа Supabase, поэтому HQ360 не может подключиться. Пересоберите с ключом.',

  'lang.ru': 'Русский',
  'lang.en': 'English',
};
