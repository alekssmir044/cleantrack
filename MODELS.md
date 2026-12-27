# Demucs и сторонние компоненты

«Чистый трек» использует профиль `quality` из [справочника](models.reference.json). В рабочей [ведомости файлов](src/engine/assets.json) зафиксированы точные URL, число байтов и SHA-256. Веса в репозиторий и в `dist` не входят.

## Происхождение

| Компонент | Проверенная ревизия | Использование |
|---|---|---|
| [StemSplitio HT-Demucs FT vocals](https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/tree/2ef0d757d3e226d0da85fb8c71514f464fcabdd0) | `2ef0d757d3e226d0da85fb8c71514f464fcabdd0` | Одна ONNX-модель с весами FP16, вход и выход FP32. [Карточка](https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx) указывает MIT. Основана на [Demucs](https://github.com/facebookresearch/demucs). |

## Установка

Для работы достаточно одного файла. Скопируйте его с исходным именем в папку `.models/` в корне проекта. Нажмите «Подготовить» в приложении или «Разделить» в очереди. Можно также нажать «Demucs» → «Выбрать папку с Demucs» и выбрать папку с диска.

| Путь в папке | Байты | SHA-256 |
|---|---:|---|
| [`htdemucs_ft_vocals_fp16weights.onnx`](https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/resolve/2ef0d757d3e226d0da85fb8c71514f464fcabdd0/htdemucs_ft_vocals_fp16weights.onnx) | 165 612 636 | `0cbe651f535415c9d26a7bb614f7d322dd5a080fa0298f2e50f478030a994dce` |

Если файла нет локально, приложение запросит его с Hugging Face. До записи в кеш проверяются размер и SHA-256. При обрыве соединения до начала ответа приложение повторит запрос до двух раз. Веса читаются из кеша при разделении. Аудио обрабатывается локально.

## Чтение M4A

У AAC приложение проверяет контейнер и передаёт звуковые данные системному декодеру Web Audio. В данном Chrome штатный декодер Apple Lossless недоступен. Поэтому для ALAC есть собственный декодер на TypeScript в отдельном воркере. Он читает таблицы пакетов, учитывает одиночное обрезание дорожки, восстанавливает моно или стерео и при необходимости переводит звук на 44 100 Гц с фильтрацией. Между блоками сохраняются отсчёты для фильтра. Временная позиция вычисляется от начала записи. Исполняемый код декодера входит в офлайн-кеш. Дополнительная загрузка, серверная перекодировка и внешняя программа для M4A не нужны.

При разработке использованы [описание таблиц QuickTime](https://developer.apple.com/documentation/quicktime-file-format/sample_table_atom), [конфигурация ALAC](https://github.com/macosforge/alac/blob/master/ALACMagicCookieDescription.txt) и публикации Apple о формате блока, декодировании остатков и предсказании. [Блоки](https://github.com/macosforge/alac/blob/master/codec/ALACDecoder.cpp) · [Кодирование остатков](https://github.com/macosforge/alac/blob/master/codec/ag_dec.c) · [Предсказание](https://github.com/macosforge/alac/blob/master/codec/dp_dec.c) · [Стерео](https://github.com/macosforge/alac/blob/master/codec/matrix_dec.c) · [Уведомление](licenses/ALAC-NOTICE.txt).

## Контракт вычислений

- Demucs получает `mix` с формой `[1, 2, 343980]` при 44 100 Гц. Внутри блока идут подряд левый и правый каналы. Для моно канал дублируется только на входе модели. После проверки `stems` с формой `[1, 4, 2, 343980]` сохраняется строка с индексом 3. Окно длится 7,8 с, шаг 5,85 с. Перекрытия склеиваются взвешенным сложением с делением на сумму двух весов.
- На выбранной сборке ONNX Runtime автоматическая оптимизация графа Demucs приводила к ошибке выделения памяти. Для этой модели отключены преобразования графа, предварительная упаковка весов и арена CPU. Тензоры освобождаются после каждого вызова. После разделения приложение завершает рабочий поток Demucs.
- Инструментал вычисляется вычитанием вокала из исходной записи. Для ручных правок исходная запись переходит в инструментал внутри выделения с плавным краем до 8 мс. WAV записывается блоками по 24 бита на отсчёт. При выходе за допустимую амплитуду пики ограничиваются.
- Используется WASM SIMD. При изоляции страницы приложение использует до половины доступных логических ядер, максимум четыре потока. Без изоляции страницы используется один поток. WebGPU не включён. Модули JS, MJS и WASM берутся из одного установленного пакета ONNX Runtime Web. Встроенный прокси ORT выключен.

## Лицензии кода

Точные версии транзитивных зависимостей приведены в [package-lock.json](package-lock.json). При сборке в `dist/licenses/` попадают копии лицензий и уведомлений. Они доступны также из [локальной сборки](http://127.0.0.1:4173/licenses/index.txt).

| Компонент | Версия | Лицензия и источник |
|---|---|---|
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime/tree/8d85527a010e294a26b274749f74294b2a32cec5) | `1.31.0-dev.20260914-8d85527a0` | [MIT](licenses/ORT-LICENSE.txt), [уведомления проекта](licenses/ORT-NOTICES.txt) |
| [wasm-media-encoders](https://github.com/arseneyr/wasm-media-encoders) | `0.7.0` | MIT для обёртки. В сборке только MP3-модуль |
| [LAME](https://lame.sourceforge.io/) | `3.100` | [LGPL](licenses/LAME-COPYING.txt). Отдельный WASM-модуль, исходники доступны на [странице проекта](https://sourceforge.net/projects/lame/files/lame/3.100/) |
| [zip.js](https://github.com/gildas-lormeau/zip.js) | `2.29.0` | BSD-3-Clause |
| [Golos Text](https://github.com/googlefonts/golos-text) | Локальные файлы WOFF2 | [SIL OFL 1.1](public/fonts/OFL.txt) |
| [Vite](https://github.com/vitejs/vite), [TypeScript](https://github.com/microsoft/TypeScript) | `8.4.6`, `5.9.3` | MIT, Apache-2.0. Используются при сборке |

Конвертация в MP3 и локальная обработка не предоставляют прав на музыку. Для испытаний использованы контрольные сигналы и собственный текст для тестового синтеза речи.
