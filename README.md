# openchamber-skills-switch

Расширение [OpenChamber](https://openchamber.ai): блок **Skills** в Work Status рядом с MCP.

- В Work Status по 10 скиллов на страницу, стрелки ← → для перехода. Слева — переключатель и тег типа, справа — имя. Клик по названию локального скилла открывает `SKILL.md` в Files.
- На отдельной вкладке Skills доступны полный список и поиск.
- Проектные скиллы помечаются «Проект», переключатель пишет правило `skill.use deny` в конфиг OpenCode (глобальный или проектный) и убирает его при включении.
- Клик по имени открывает `SKILL.md` в стандартном редакторе Files OpenChamber; если окно приложения недоступно — запасной встроенный редактор с проверкой версии файла.
- Скиллы, закрытые другим правилом доступа, помечаются «Правило» и не переключаются.

## Установка

Settings → Extensions → добавить папку `dist` (или ссылка `openchamber://extensions/install?path=<абсолютный путь>/dist`).

## Сборка

```sh
bun build.js   # dist/ из skills-switch/ (panel + service)
bun ~/path/to/openchamber-src/packages/sdk/scripts/check-guest.ts dist
node check.mjs # интеграционные проверки против реального OpenCode
node global.mjs
```

Проверки требуют локальный `opencode` в PATH; тесты изолированы во временных каталогах.
