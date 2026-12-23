// Interface texts. To add a language, copy the "en" block and translate it.
const TEXTS = {
  en: {
    title: 'Cameras', all: 'All', live: 'Live', archive: 'Archive', normal: 'Normal', normalHint: 'Lighter on the network', hdHint: 'Full quality',
    sound: 'Sound', fullscreen: 'Full screen', settings: 'Settings', prevPage: 'Previous cameras', nextPage: 'Next cameras',
    ptz: 'Turn the camera', up: 'Up', down: 'Down', left: 'Left', right: 'Right', preset: 'Position', ptzFailed: 'The camera did not accept the command',
    prevMonth: 'Previous month', nextMonth: 'Next month', prevDay: 'Previous day', nextDay: 'Next day', hasRecs: 'has recordings',
    daysMarked: 'Days with recordings are highlighted', noRecsMonth: 'No recordings this month', findingDays: 'Looking for days with recordings…',
    play: 'Play', pause: 'Pause', back30: '−30 s', fwd30: '+30 s', prevRec: 'Previous recording', nextRec: 'Next recording',
    markStart: 'Start here', markEnd: 'End here', clearMarks: 'Clear selection', keyI: 'Key I', keyO: 'Key O',
    timeline: 'Recordings timeline', timelineHint: 'Click to watch from this time. Hold Shift and drag to select a part. Scroll to zoom',
    connecting: 'Connecting…', noSignal: 'No signal, reconnecting…', loading: 'Loading…', playFailed: 'Could not play this recording',
    noRecHere: 'No recording at this time', noMore: 'No more recordings', findingRecs: 'Looking for recordings…', noRecsDay: 'No recordings on this day',
    clickTimeline: 'Click the timeline to watch', pickTime: 'Pick a time on the timeline', noLink: 'No connection to the recorder',
    download: 'Download', downloadThis: 'Download this recording', preparing: 'Preparing the file…', tooLong: 'Too long, 2 hours at most',
    noRecsRange: 'No recordings in this part', dlFailed: 'Could not download', filesSaved: 'Files downloaded', fileSaved: 'Saved to Downloads', s: 's', min: 'min',
    setupTitle: 'Connect your recorder', setupText: 'Enter the same login and password you use on the recorder itself. They stay on this computer.',
    address: 'Recorder address', login: 'Login', password: 'Password', connect: 'Connect', cancel: 'Cancel', save: 'Save',
    err_input: 'Fill in the address, login and password.',
    err_unreachable: 'Nothing answers at this address. Check the address and that you are on the same network as the recorder.',
    err_auth: 'Wrong login or password. Do not guess: after several mistakes the recorder locks the account for about 30 minutes.',
    err_unsupported: 'This device answers, but it does not look like a Dahua-compatible recorder.',
    err_server: 'The program does not respond. Open it again from the shortcut.',
    camerasTitle: 'Cameras', camerasText: 'Names come from the recorder. Type your own to change it on this computer only; leave it empty to use the original.',
    name: 'Name', show: 'Show', rotates: 'Rotates', otherRecorder: 'Change connection',
    parkedTitle: 'Cameras are open in another window', parkedText: 'Video plays in one window at a time so as not to overload the recorder.', watchHere: 'Watch here',
    noCodec: 'This browser cannot play H.265 video. Open the program in Google Chrome or switch the camera to H.264.',
  },
  uk: {
    title: 'Камери', all: 'Усі', live: 'Наживо', archive: 'Архів', normal: 'Звичайна', normalHint: 'Менше навантаження на мережу', hdHint: 'Повна якість',
    sound: 'Звук', fullscreen: 'На весь екран', settings: 'Налаштування', prevPage: 'Попередні камери', nextPage: 'Наступні камери',
    ptz: 'Поворот камери', up: 'Вгору', down: 'Вниз', left: 'Вліво', right: 'Вправо', preset: 'Позиція', ptzFailed: 'Камера не прийняла команду',
    prevMonth: 'Попередній місяць', nextMonth: 'Наступний місяць', prevDay: 'Попередній день', nextDay: 'Наступний день', hasRecs: 'є записи',
    daysMarked: 'Підсвічено дні, де є записи', noRecsMonth: 'Цього місяця записів немає', findingDays: 'Шукаю дні з записами…',
    play: 'Грати', pause: 'Пауза', back30: '−30 с', fwd30: '+30 с', prevRec: 'Попередній запис', nextRec: 'Наступний запис',
    markStart: 'Початок тут', markEnd: 'Кінець тут', clearMarks: 'Скинути відрізок', keyI: 'Клавіша I', keyO: 'Клавіша O',
    timeline: 'Шкала записів', timelineHint: 'Клік — дивитися з цього часу. Shift і протягнути — виділити відрізок. Прокручування — масштаб',
    connecting: 'Підключення…', noSignal: 'Немає сигналу, підключаюся знову…', loading: 'Завантаження…', playFailed: 'Не вдалося відтворити цей запис',
    noRecHere: 'Немає запису на цей час', noMore: 'Далі записів немає', findingRecs: 'Шукаю записи…', noRecsDay: 'За цей день записів немає',
    clickTimeline: 'Натисніть на шкалу, щоб дивитися', pickTime: 'Оберіть час на шкалі', noLink: 'Немає зв’язку з реєстратором',
    download: 'Скачати', downloadThis: 'Скачати цей запис', preparing: 'Готую файл…', tooLong: 'Відрізок задовгий, щонайбільше 2 години',
    noRecsRange: 'У цьому відрізку немає записів', dlFailed: 'Не вдалося скачати', filesSaved: 'Скачано файлів', fileSaved: 'Файл у «Завантаженнях»', s: 'с', min: 'хв',
    setupTitle: 'Підключіть реєстратор', setupText: 'Введіть той самий логін і пароль, що й на самому реєстраторі. Вони залишаться на цьому комп’ютері.',
    address: 'Адреса реєстратора', login: 'Логін', password: 'Пароль', connect: 'Підключити', cancel: 'Скасувати', save: 'Зберегти',
    err_input: 'Заповніть адресу, логін і пароль.',
    err_unreachable: 'За цією адресою ніхто не відповідає. Перевірте адресу й чи ви в одній мережі з реєстратором.',
    err_auth: 'Неправильний логін або пароль. Не вгадуйте: після кількох помилок реєстратор блокує вхід приблизно на 30 хвилин.',
    err_unsupported: 'Пристрій відповідає, але не схожий на реєстратор, сумісний з Dahua.',
    err_server: 'Програма не відповідає. Відкрийте її ще раз ярликом.',
    camerasTitle: 'Камери', camerasText: 'Назви беруться з реєстратора. Впишіть свою, щоб змінити її лише на цьому комп’ютері; порожнє поле поверне оригінальну.',
    name: 'Назва', show: 'Показувати', rotates: 'Повертається', otherRecorder: 'Змінити підключення',
    parkedTitle: 'Камери відкрито в іншому вікні', parkedText: 'Відео грає лише в одному вікні, щоб не перевантажувати реєстратор.', watchHere: 'Дивитися тут',
    noCodec: 'Цей браузер не вміє H.265. Встановіть Google Chrome або перемкніть камеру на H.264.',
  },
};

export let lang = 'en';
export function setLang(want) {
  const list = want && want !== 'auto' ? [want] : navigator.languages;
  lang = list.map(l => l.slice(0, 2)).find(l => TEXTS[l]) || 'en';
  document.documentElement.lang = lang;
  document.title = t('title');
}
export const t = key => TEXTS[lang][key] ?? TEXTS.en[key] ?? key;
export function applyTexts() {
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = t(e.dataset.t);
  for (const e of document.querySelectorAll('[data-h]')) e.title = t(e.dataset.h);
  for (const e of document.querySelectorAll('[data-a]')) e.setAttribute('aria-label', t(e.dataset.a));
}
