# Kanso Extensions Repository Template

Шаблон публичного репозитория расширений для аудиоплеера **Kanso**.

## Структура репозитория

```text
.
├── .github/workflows/build-registry.yml  # Автосборка при пуше в src/
├── dist/                                 # Собранные .hifiext архивы
├── src/
│   └── example-provider/                 # Пример плагина (.hifiext ABI v1)
│       ├── manifest.json
│       └── index.js
├── build_registry.py                     # Скрипт упаковки .hifiext и генерации registry.json
└── registry.json                         # Индекс репозитория для Kanso
```

## Быстрый старт

1. Скопируйте содержимое `extensions-repo-template/` в отдельный публичный GitHub-репозиторий (`Wollmax/Kanso-Extensions`).
2. Добавьте или измените плагины в `src/<plugin-id>/` (`manifest.json` + `index.js`).
3. Запустите локальную сборку (опционально, для проверки) или сделайте `git push` в ветку `main`:
   ```bash
   python build_registry.py
   ```
   При пуше в GitHub workflow `.github/workflows/build-registry.yml` автоматически:
   - упакует каждый подкаталог `src/*/` в `dist/<id>.hifiext` (ZIP без лишней корневой папки);
   - вычислит `SHA-256` каждого пакета;
   - обновит `registry.json` с актуальными `raw.githubusercontent.com` ссылками.

## Подключение в Kanso

1. Откройте **Kanso** → **Настройки** → **Плагины и загрузки** → вкладка **Репозиторий**.
2. Нажмите кнопку добавления репозитория (**Добавить репозиторий Mornye**).
3. Вставьте прямую HTTPS-ссылку на `registry.json` вашего репозитория:
   ```text
   https://raw.githubusercontent.com/Wollmax/Kanso-Extensions/main/registry.json
   ```
4. Обновите каталог и установите нужное расширение — Kanso автоматически проверит `SHA-256` и установит `.hifiext` пакет.
