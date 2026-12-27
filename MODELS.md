# Модели и сторонние компоненты

«Чистый трек» использует профиль `quality` из [справочника](models.reference.json). В рабочей [ведомости файлов](src/engine/assets.json) зафиксированы точные URL, число байтов и SHA-256. Веса в репозиторий и в `dist` не входят.

## Происхождение

| Компонент | Проверенная ревизия | Использование |
|---|---|---|
| [StemSplitio HT-Demucs FT vocals](https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/tree/2ef0d757d3e226d0da85fb8c71514f464fcabdd0) | `2ef0d757d3e226d0da85fb8c71514f464fcabdd0` | Одна ONNX-модель с весами FP16, вход и выход FP32. [Карточка](https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx) указывает MIT. Основана на [Demucs](https://github.com/facebookresearch/demucs). |
| [Whisper Small timestamped](https://huggingface.co/onnx-community/whisper-small_timestamped/tree/65caa70f294b46e1c33ff820aae6b16d048ab818) | `65caa70f294b46e1c33ff820aae6b16d048ab818` | Многоязычный энкодер FP32 и объединённый декодер Q8. В [карточке конвертации](https://huggingface.co/onnx-community/whisper-small_timestamped) нет отдельного поля лицензии. Указанная [базовая модель OpenAI](https://huggingface.co/openai/whisper-small) помечена Apache-2.0. |

## Предварительная загрузка и перенос

Для ручной установки сохраните следующие восемь файлов в одну папку с подкаталогом `onnx`. Каждое имя ведёт к закреплённой ревизии. Кнопка «Модели» → «Выбрать папку с моделями» принимает эту папку с диска. Для автоматической установки без интернета можно положить их в `.models/` в корне проекта. Тогда достаточно нажать «Подготовить» в приложении или «Обработать» в очереди.

| Путь в папке | Байты | SHA-256 |
|---|---:|---|
| [`htdemucs_ft_vocals_fp16weights.onnx`](https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/resolve/2ef0d757d3e226d0da85fb8c71514f464fcabdd0/htdemucs_ft_vocals_fp16weights.onnx) | 165 612 636 | `0cbe651f535415c9d26a7bb614f7d322dd5a080fa0298f2e50f478030a994dce` |
| [`onnx/encoder_model.onnx`](https://huggingface.co/onnx-community/whisper-small_timestamped/resolve/65caa70f294b46e1c33ff820aae6b16d048ab818/onnx/encoder_model.onnx) | 352 791 798 | `c0908c1ef2326f5487d1f77e56c6925f910ae56c87fa269ed885682ac851e588` |
| [`onnx/decoder_model_merged_quantized.onnx`](https://huggingface.co/onnx-community/whisper-small_timestamped/resolve/65caa70f294b46e1c33ff820aae6b16d048ab818/onnx/decoder_model_merged_quantized.onnx) | 156 795 750 | `c831996a6d5a535cf17447b0d7ecc36da6b72696e6fb906852ba6136b9199abb` |
| [`config.json`](https://huggingface.co/onnx-community/whisper-small_timestamped/resolve/65caa70f294b46e1c33ff820aae6b16d048ab818/config.json) | 2 227 | `457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18` |
| [`preprocessor_config.json`](https://huggingface.co/onnx-community/whisper-small_timestamped/resolve/65caa70f294b46e1c33ff820aae6b16d048ab818/preprocessor_config.json) | 339 | `a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d` |
| [`tokenizer.json`](https://huggingface.co/onnx-community/whisper-small_timestamped/resolve/65caa70f294b46e1c33ff820aae6b16d048ab818/tokenizer.json) | 2 480 466 | `27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566` |
| [`tokenizer_config.json`](https://huggingface.co/onnx-community/whisper-small_timestamped/resolve/65caa70f294b46e1c33ff820aae6b16d048ab818/tokenizer_config.json) | 282 683 | `2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce` |
| [`generation_config.json`](https://huggingface.co/onnx-community/whisper-small_timestamped/resolve/65caa70f294b46e1c33ff820aae6b16d048ab818/generation_config.json) | 3 893 | `f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0` |

Всего **677 969 792 байта**. При установке каждый файл сверяется по размеру и хешу в ходе записи. При отмене сохраняются полностью проверенные файлы. Неполный файл потребуется загрузить заново. В браузере данные доступны через Cache Storage с ключами из SHA-256. Другой профиль браузера, протокол, адрес сервера или порт дают отдельное хранилище.

После временного сбоя подключения модуль установки сам повторит запрос до двух раз, пока не начал принимать файл. Если прервалась сама передача, можно нажать «Повторить». Уже проверенные файлы останутся в кеше. Только модуль установки может запрашивать файлы на Hugging Face и связанных доменах выдачи весов. При ручном импорте он читает только выбранные локальные файлы. Во время анализа Demucs читает веса из кеша, а Transformers.js работает с `allowRemoteModels=false`, `local_files_only=true` и локальным чтением из того же кеша.

## Чтение M4A

У AAC приложение проверяет контейнер и передаёт звуковые данные системному декодеру Web Audio. В данном Chrome штатный декодер Apple Lossless недоступен. Поэтому для ALAC есть собственный декодер на TypeScript в отдельном воркере. Он читает таблицы пакетов, учитывает одиночное обрезание дорожки, восстанавливает моно или стерео и при необходимости переводит звук на 44 100 Гц с фильтрацией. Между блоками сохраняются отсчёты для фильтра. Временная позиция вычисляется от начала записи. Исполняемый код декодера входит в офлайн-кеш. Дополнительная загрузка, серверная перекодировка и внешняя программа для M4A не нужны.

При разработке использованы [описание таблиц QuickTime](https://developer.apple.com/documentation/quicktime-file-format/sample_table_atom), [конфигурация ALAC](https://github.com/macosforge/alac/blob/master/ALACMagicCookieDescription.txt) и публикации Apple о формате блока, декодировании остатков и предсказании. [Блоки](https://github.com/macosforge/alac/blob/master/codec/ALACDecoder.cpp) · [Кодирование остатков](https://github.com/macosforge/alac/blob/master/codec/ag_dec.c) · [Предсказание](https://github.com/macosforge/alac/blob/master/codec/dp_dec.c) · [Стерео](https://github.com/macosforge/alac/blob/master/codec/matrix_dec.c) · [Уведомление](licenses/ALAC-NOTICE.txt).

## Контракт вычислений

- Demucs получает `mix` с формой `[1, 2, 343980]` при 44 100 Гц. Внутри блока идут подряд левый и правый каналы. Для моно канал дублируется только на входе модели. После проверки `stems` с формой `[1, 4, 2, 343980]` сохраняется строка с индексом 3. Окно длится 7,8 с, шаг 5,85 с. Перекрытия склеиваются взвешенным сложением с делением на сумму двух весов.
- На выбранной сборке ONNX Runtime автоматическая оптимизация графа Demucs приводила к ошибке выделения памяти. Для этой модели отключены преобразования графа, предварительная упаковка весов и арена CPU. Тензоры освобождаются после каждого вызова. Перед запуском Whisper закрываются сессия и отдельный рабочий поток Demucs.
- Для Whisper стереовокал сводится в моно, затем преобразуется на 16 кГц полифазным фильтром. Есть один уровень нарезки длительностью до 30 с с шагом 20 с. При возможности границы сдвигаются в тишину. Используются `language: 'ru'`, `task: 'transcribe'`, `return_timestamps: 'word'`, `chunk_length_s: 0` и `max_new_tokens: 444`. Явный предел генерации отключает в этой версии Transformers.js повторный проход по дополнению окна тишиной. Выбранные 444 токена оставляют место для служебного префикса в контексте декодера из 448 токенов. Исходные ответы с отметками времени хранятся отдельно от разметки редактора. Уточнение границ опирается на измеренные паузы вокала, без распределения времени равномерно по тексту.
- В обоих движках используется WASM SIMD. При изоляции страницы приложение использует до половины доступных логических ядер, максимум четыре потока. Без изоляции страницы используется один поток. WebGPU не включён. Модули JS, MJS и WASM берутся из одного установленного пакета ONNX Runtime Web. Встроенный прокси ORT выключен.

## Лицензии кода

Точные версии транзитивных зависимостей приведены в [package-lock.json](package-lock.json). При сборке в `dist/licenses/` попадают копии лицензий и уведомлений. Они доступны также из [локальной сборки](http://127.0.0.1:4173/licenses/index.txt).

| Компонент | Версия | Лицензия и источник |
|---|---|---|
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime/tree/8d85527a010e294a26b274749f74294b2a32cec5) | `1.31.0-dev.20260914-8d85527a0` | [MIT](licenses/ORT-LICENSE.txt), [уведомления проекта](licenses/ORT-NOTICES.txt) |
| [Transformers.js](https://github.com/huggingface/transformers.js) | `4.3.2` | Apache-2.0 |
| [Tokenizers.js](https://github.com/huggingface/tokenizers.js), [Jinja](https://github.com/huggingface/huggingface.js) | `0.2.0`, `0.5.13` | Apache-2.0, MIT |
| [wasm-media-encoders](https://github.com/arseneyr/wasm-media-encoders) | `0.7.0` | MIT для обёртки. В сборке только MP3-модуль |
| [LAME](https://lame.sourceforge.io/) | `3.100` | [LGPL](licenses/LAME-COPYING.txt). Отдельный WASM-модуль, исходники доступны на [странице проекта](https://sourceforge.net/projects/lame/files/lame/3.100/) |
| [zip.js](https://github.com/gildas-lormeau/zip.js) | `2.29.0` | BSD-3-Clause |
| [Golos Text](https://github.com/googlefonts/golos-text) | Локальные файлы WOFF2 | [SIL OFL 1.1](public/fonts/OFL.txt) |
| [Vite](https://github.com/vitejs/vite), [TypeScript](https://github.com/microsoft/TypeScript) | `8.4.6`, `5.9.3` | MIT, Apache-2.0. Используются при сборке |

Конвертация в MP3 и локальная обработка не предоставляют прав на музыку. Для испытаний использованы контрольные сигналы и собственный текст для тестового синтеза речи.
