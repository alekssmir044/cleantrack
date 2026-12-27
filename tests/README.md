# Повторная проверка

Эти команды нужны для воспроизведения испытаний. Для обычной работы достаточно [инструкции пользователя](../README.md).

Выполняйте из корня проекта. Подойдёт macOS с установленными Chrome, голосом Milena, Node.js, Python 3 и FFmpeg с ffprobe. Браузерные проверки используют уже установленный Playwright. Скрипт ищет его в среде Codex и по обычным путям Node. Если он установлен отдельно, укажите переменную `PLAYWRIGHT_MODULE` с абсолютным путём к `playwright/index.mjs`. Сценарии не ставят дополнительные пакеты.

Сохраните контрольные MP3 и FLAC из исходного комплекта в `qa/`. Тесты готовят новые речевые сигналы локально в `.work/`. Модели для воспроизводимой автономной установки возьмите из `.models/` либо подготовьте [по ведомости](../MODELS.md). Веса и звуковые файлы не входят в сборку.

```sh
npm ci
npm test
node qa/window-reference.mjs
npm run build
python3 tests/generate-spoken.py
python3 tests/generate-lexical.py
python3 tests/generate-tagged.py
python3 tests/generate-m4a.py
npm start
```

Оставьте сервер на штатном адресе. Остальные команды запускайте в другом окне терминала, последовательно. Каждое новое имя `PROFILE` должно указывать на новую служебную папку в `.work/` или `test-output/`. Указанные в группе проверки с одним именем повторно открывают только её контрольные проекты. При повторении всего цикла выберите новые имена. Не указывайте рабочий профиль браузера. Тест восстановления намеренно портит контрольные данные в изолированном профиле. Установка больших моделей в каждый новый профиль требует дополнительного места на диске.

## Запуск и контрольные слова

```sh
node tests/server.mjs
node tests/browser/install.mjs
PROFILE=.work/qa-short LABEL=final35 SPEECH=.work/speech35.flac EXPECT=4 \
  STATS=test-output/short-rss.json python3 tests/measure-macos.py node tests/browser/offline.mjs
python3 qa/check-export.py test-output/final35-result.mp3 --duration 35
python3 tests/check-speech.py final35
PROFILE=.work/qa-short node tests/browser/playback.mjs
python3 tests/check-playback.py
PROFILE=.work/qa-short node tests/browser/desktop.mjs
```

`offline.mjs` ставит модели, добавляет личное слово, включает офлайн-режим контекста Chrome, перезагружает приложение под контролем сервис-воркера, импортирует новую запись и выгружает MP3. `playback.mjs` делает ответвление от двух узлов Web Audio в тестовой вкладке. Для сверки выводятся отсчёты, которые идут на выход проигрывателя. Системный звук и микрофон не используются. Служебный модуль наблюдения добавляется во временный файл `dist/qa-output-observer.mjs` только на время теста и удаляется при выходе. Не пересобирайте приложение в это время. `desktop.mjs` требует именно профиль с 35-секундной записью.

## Длинная запись и потоковый архив

```sh
PROFILE=.work/qa-long LABEL=long3 STATS=test-output/long-rss.json \
  python3 tests/measure-macos.py node tests/browser/long.mjs
python3 qa/check-export.py test-output/long3-clean.mp3 --duration 180
python3 tests/check-long.py long3
PROFILE=.work/qa-long node tests/browser/memory.mjs
PROFILE=.work/qa-long node tests/browser/large.mjs
PROFILE=.work/qa-long node tests/browser/cancel-export.mjs
python3 tests/check-large.py
python3 qa/check-export.py test-output/large-full.zip --count 28
```

Последние четыре команды проверяют большой архив и отмену выдачи. Подготовьте несколько свободных гигабайт. В сценарии 28 копий одной и той же исходной записи. Выбор назначения для потоковой записи автоматизирован через реальный файловый дескриптор OPFS. Вторая выдача использует обычные загрузки частями. Сравнение охватывает содержимое каждого файла и порядок, без зависимости от дат в ZIP.

## Очередь и решения в редакторе

```sh
PROFILE=.work/qa-queue STATS=test-output/batch-rss.json \
  python3 tests/measure-macos.py node tests/browser/batch.mjs
python3 qa/check-export.py test-output/stress-results.zip --count 100
python3 tests/check-batch.py
PROFILE=.work/qa-queue node tests/browser/editor.mjs
python3 tests/check-editor.py
python3 qa/check-export.py test-output/editor-all.zip --count 3
PROFILE=.work/qa-queue node tests/browser/repair.mjs
cmp test-output/repair-before.mp3 test-output/repair-after.mp3
PROFILE=.work/qa-controls node tests/browser/queue-controls.mjs
python3 qa/check-export.py test-output/controls-all.zip --count 3
PROFILE=.work/qa-controls node tests/browser/partial.mjs
python3 qa/check-export.py test-output/partial-clean.mp3 --duration 35
python3 tests/check-partial.py
PROFILE=.work/qa-controls node tests/browser/lexical.mjs
python3 tests/check-lexical.py
python3 qa/check-export.py test-output/lexical-clean.mp3 --duration 25.887
python3 qa/check-export.py test-output/lexical-reviewed.mp3 --duration 25.887
PROFILE=.work/qa-controls node tests/browser/tagged.mjs
python3 qa/check-export.py test-output/tagged-clean.mp3 --duration 11
python3 tests/check-tagged.py
```

Проверка отмены требует пустого профиля. У проверки частичной разметки не должно быть сохранённого анализа идентичного файла. Для версии после новой сборки и старого тестового профиля можно задать `REFRESH=1`. Переменная включает поиск обновления сервис-воркера и повторное открытие тестовой вкладки.

В сценарии `tagged.mjs` из служебного профиля во время выделения вокала удаляется один файл конфигурации Whisper. Сценарий проверяет остановку на стадии распознавания, восстановление из локальной папки без интернета и запуск только недостающего этапа. Исходная проверочная запись имеет два канала, частоту 48 кГц, переменный битрейт, обложку в виде тестового сигнала и заполненные поля метаданных.

## M4A и второй браузер

Выполните `python3 tests/generate-m4a.py` после генерации речи. Для набора файлов с кодировщиком macOS нужна штатная утилита `afconvert`. Порядок проверок для Chrome следующий.

```sh
node tests/check-alac.mjs
PROFILE=.work/qa-m4a STATS=test-output/m4a-rss.json \
  python3 tests/measure-macos.py node tests/browser/m4a.mjs
python3 qa/check-export.py test-output/m4a-all.zip --count 6
python3 tests/check-m4a.py
```

Сначала сверяются отсчёты всех тестовых ALAC с независимым FFmpeg на исходной частоте, затем измеряется ошибка при переводе на 44 100 Гц. Проверка Chrome включает один намеренно повреждённый M4A и шесть исправных, с разным числом каналов, частотой и кодеком. Выполняются A/B, перезагрузка редактора, отдельный экспорт и экспорт в ZIP. Последний скрипт использует в качестве эталона реальный вход M4A до обработки, учитывает различие между сведением в моно для целочисленного и вещественного кодирования, проверяет положение всех 10 слов и фоновый сигнал.

Для дополнительного испытания в настольном WebKit укажите `PLAYWRIGHT_MODULE` для установленной версии Playwright с подходящим WebKit. При необходимости можно задать `WEBKIT_BINARY` с путём к `pw_run.sh`. Тест использует новые временный и постоянный профили. С `WEBKIT_AUDIO=1` после проверки загрузки очереди, истории и локального хранения запускаются модели и экспорт моно ALAC.

```sh
WEBKIT_AUDIO=1 node tests/browser/webkit.mjs
python3 qa/check-export.py test-output/webkit-alac.mp3 --duration 6
```

Дополнительный тест длительности на Mac запускается при работающем `npm run dev` и наличии `.work/speech35.flac`. Он готовит трёхминутный стереофайл 48 кГц, кодирует его в AAC-LC и ALAC штатным средством macOS и вызывает декодер приложения в Chrome. Для каждого канала сравнивается девять отрезков с отдельным декодированием в FFmpeg. Временные файлы удаляются.

```sh
BASE=http://127.0.0.1:5199/ node tests/browser/m4a-length.mjs
```

Для отдельной сквозной проверки длинного M4A в рабочей сборке запустите следующие команды при работающем `npm start`. Вход — 180 с тестовой смеси, закодированной в AAC-LC средствами macOS при 48 кГц. Режим `CONTINUOUS=1` пропускает искусственные остановки этого прогона. Команда без `AAC_48` и `CONTINUOUS` в разделе длительной проверки по-прежнему проверяет FLAC и восстановление после двух остановок.

```sh
AAC_48=1 CONTINUOUS=1 LABEL=long-aac PROFILE=.work/qa-long-aac STATS=test-output/long-aac-rss.json \
  python3 tests/measure-macos.py node tests/browser/long.mjs
python3 qa/check-export.py test-output/long-aac-clean.mp3 --duration 180
python3 tests/check-long.py long-aac
REFRESH=1 PROFILE=.work/qa-long-aac node tests/browser/review-end.mjs
```

Последняя команда переоткрывает тестовый M4A, выбирает последнее слово, набирает время с запятой, проверяет фактическую границу, отменяет ручную правку и сверяет MP3 с предыдущим экспортом.

## Сто разных исходников

Дополнительная нагрузочная проверка без копий занимает существенно больше времени, чем `batch.mjs`. Используйте пустой профиль. Скрипту нужны контрольные M4A из предыдущего раздела. Входы создаются в служебной папке и отличаются по звуку. У 11 есть речь с известными словами, у остальных 89 разные стационарные сигналы для контроля каналов. Список и SHA-256 читает только сценарий теста.

```sh
python3 tests/generate-unique.py
PROFILE=.work/qa-unique STATS=test-output/unique-rss.json \
  python3 tests/measure-macos.py node tests/browser/unique.mjs
python3 qa/check-export.py test-output/unique-results.zip --count 100
python3 tests/check-unique.py
REFRESH=1 PROFILE=.work/qa-unique node tests/browser/reopen.mjs
```

В распакованном архиве проверяются все MP3 и отчёты, амплитуды известных частот в каждом канале, остаток другой частоты, смещение и ошибка вне правок. Погрешность на речевых фрагментах рассчитывается с поправкой на задержку кодирования. Покрытие контрольных слов измеряется относительно заранее размеченных интервалов с учётом начальной паузы.

В `reopen.mjs` используется тот же временный профиль, что и в `unique.mjs`. Проверяется сохранность всех 100 проектов при новом запуске Chrome, доступ без интернета и побайтовое совпадение повторно выданного MP3 с содержимым ZIP. При наличии более новой сборки перед проверкой обновляется кеш интерфейса.

По желанию `STOP_UTC` в формате ISO 8601 ограничивает время испытания. По достижении границы тест нажмёт «Пауза» и оставит промежуточный журнал. Прогон можно продолжить тем же профилем. Счётчик времени в этом случае относится к последнему запуску.

## Один поток

В отдельном терминале выполните `node tests/browser/unisolated.mjs`. Только этот тестовый сервер работает без COOP и COEP на `127.0.0.1:4191`. После прогона завершите его через Ctrl+C.

```sh
SINGLE=1 BASE=http://127.0.0.1:4191/ LABEL=single node tests/browser/offline.mjs
python3 qa/check-export.py test-output/single-result.mp3 --duration 5.777
```

## Сервер разработки

При работающем `npm run dev` в соседнем терминале запустите `BASE=http://127.0.0.1:5199/ node tests/browser/dev.mjs`. Проверяется изоляция в Chrome и отсутствие прямого доступа к контрольным файлам. Для проверки расширения в корне на время запроса создаётся служебный текстовый файл с суффиксом `.M4A` и уникальным именем.

## Переносимый пакет

`npm run bundle` создаёт ZIP с исходным кодом, готовой сборкой и отчётами. Сверьте его с рабочей папкой и распакуйте в отдельное пустое место. Пример для macOS.

```sh
npm run bundle
python3 tests/check-package.py
mkdir -p test-output/portable
ditto -x -k release/CleanTrack.zip test-output/portable
cd test-output/portable/CleanTrack
PORT=4192 node scripts/serve.mjs
```

В другом окне из корня проекта выполните `BASE=http://127.0.0.1:4192/ node tests/server.mjs`. Для необязательного испытания первоначального интернет-скачивания из пустой установки используйте отдельный адрес и пустой профиль. Это ещё около 678 МБ трафика к указанным в ведомости источникам. Во время этого испытания аудио в браузер не добавляется.

```sh
PROFILE=.work/qa-internet PUBLIC_MODELS=1 BASE=http://127.0.0.1:4192/ node tests/browser/public-install.mjs
PROFILE=.work/qa-internet PUBLIC_MODELS=1 BASE=http://127.0.0.1:4192/ RECONNECT=1 node tests/browser/public-install.mjs
```

Команда с `RECONNECT=1` убирает из этого тестового профиля один служебный JSON размером 339 байт и имитирует сброс первого подключения. Проверяется автоматическое восстановление, отсутствие повторной загрузки больших файлов и полная проверка кеша без сети.

## Как читать результаты

- `test-output/visual/` содержит снимки экрана. Отчёты `*-network.json` содержат пути ресурсов, список воркеров и отклонения от локальных GET и HEAD.
- `measure-macos.py` с интервалом примерно 0,8 с опрашивает процессы запущенной команды. В каждой строке JSON указаны прошедшие секунды, сумма RSS в МиБ, максимальный RSS одного процесса рендеринга Chrome в МиБ и сумма загрузки CPU. Возможны пропуски мгновенных пиков и повторный учёт общих страниц. Показания JS-кучи имеют другой смысл.
- В `check-speech.py` и `check-long.py` сначала компенсируется постоянная задержка MP3. Сравнение с известным фоном учитывает и остаток речи, и изменение фона, и ошибку кодека. Для пауз и соседних слов полезно дополнительное прослушивание.
- Сценарии работают с тестовой речью и сигналами, не перебирают папки владельца и не распознают повторно выгруженный MP3. После проверки можно удалить только созданные служебные папки с тестовыми профилями.
