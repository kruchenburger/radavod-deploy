# radavod-deploy

Выкладка [radavod](https://github.com/kruchenburger/radavod) на аккаунт Cloudflare kruchenburger. Здесь хранится то, чему не место в публичном репозитории: имена Worker, домены, настройки стендов и ключ выкладки.

| Стенд  | Worker         | Адрес                                   | Данные                   |
| ------ | -------------- | --------------------------------------- | ------------------------ |
| `test` | `radavod-test` | `https://radavod.stg.kruchenburger.dev` | только вымышленная семья |
| `prod` | `radavod`      | `https://radavod.kruchenburger.dev`     | настоящая семья          |

У каждого Worker свои Durable Objects, общих данных у стендов нет.

## Как выложить

Нужен полный SHA коммита из `main` radavod, слитого и с зелёным CI. Подходит только коммит, который сам был вершиной `main`: коммиты внутри ветки не подходят, даже если у них зелёный CI.

```sh
gh workflow run deploy.yml -R kruchenburger/radavod-deploy --ref main -f environment=test -f sha=<40 знаков>
gh run list -R kruchenburger/radavod-deploy -w deploy.yml
```

Проверьте тестовый стенд, потом выложите тот же SHA с `environment=prod`.

### Что проверяет workflow

1. `gate` отказывает, если:
   - запуск идёт не из `main` этого репозитория;
   - коммита нет в `main` radavod;
   - CI после push в `main` для этого коммита не зелёный;
   - для `prod`: этот SHA ещё не выкладывался на `test` успешно, со всеми проверками;
   - на стенде уже есть миграция Durable Objects, о которой коммит не знает;
   - в `wrangler.jsonc` приложения или в `settings/` есть неизвестный ключ, чужой Durable Object, не тот домен, `workers_dev: true` (полный список в `src/config.ts`);
   - `RP_ID` стенда не равен его домену, `ORIGIN` не равен `https://` и домену, или `SETUP_CODE` записан переменной.
2. `build` собирает приложение и прогоняет его стражей: `guard:ddd`, `guard:copy`, `guard:data`, `guard:licenses`. Коммит, в котором какого-то из них ещё нет, не соберётся. Здесь работает чужой код (зависимости), поэтому секретов нет.
3. `deploy` берёт из сборки только файлы, копирует их в новую папку по правилам `src/artifact.ts`, а настройки читает из самого коммита. Токен и код установки есть только в последнем шаге, код приложения в этом задании не запускается.
4. `smoke` ждёт DNS и сертификат до 15 минут и проверяет стенд: `/health` отвечает 200 с нужной версией и обоими объектами, `/api/people` отвечает 401, `/api/session` без входа отвечает `null` и не выдаёт сессию, в HTML нет внешних запросов, заголовки совпадают с `_headers` сборки. Заголовки, которые ставит сам Worker, кроме `content-type`, отсюда не видны: когда они появятся, их нужно добавить в `src/smoke.ts`.

Если упал только `smoke`, нажмите «Re-run failed jobs»: проверки повторятся без новой выкладки. Запуск с упавшим `smoke` не даёт права на `prod`.

Версия на стенде: первые 12 знаков SHA.

## Вход и код установки

У каждого стенда в `settings/` две переменные входа:

| Переменная | `test`                                  | `prod`                              |
| ---------- | --------------------------------------- | ----------------------------------- |
| `RP_ID`    | `radavod.stg.kruchenburger.dev`         | `radavod.kruchenburger.dev`         |
| `ORIGIN`   | `https://radavod.stg.kruchenburger.dev` | `https://radavod.kruchenburger.dev` |

Ключи доступа (passkeys) привязаны к `RP_ID`: если его поменять, войти старыми ключами будет нельзя. `gate` сверяет обе переменные с доменом стенда, поэтому меняются они только вместе с доменом. Переменные уходят в Worker при каждой выкладке, в том числе коммиту, который их ещё не читает.

`SETUP_CODE` — секрет Worker. Он впускает первого хранителя и ещё одного каждый раз, когда код новый; использованный код больше никого не впускает. Код короче 20 знаков или его отсутствие держат установку закрытой.

Код берётся из секрета репозитория: `SETUP_CODE_TEST` для `test`, `SETUP_CODE_PROD` для `prod`. Чужой стенд кода не получает никогда. Эти секреты записывает Terraform в `infra` из Bitwarden Secrets Manager, руками их никто не задаёт. Шаг Upload to Cloudflare передаёт код вместе с выкладкой через `wrangler deploy --secrets-file` из временного файла и удаляет файл; значение не печатается и не попадает в командную строку.

- Секрета нет: выкладка проходит, в сводке запуска предупреждение. Worker оставляет код, который у него был; у нового стенда установка закрыта.
- Секрет короче 20 видимых знаков или с пробелом: выкладка падает до загрузки, значение не печатается.
- Новый код из `infra` начинает работать со следующей выкладки. Чтобы впустить ещё одного хранителя без нового коммита, выложите на стенд тот же SHA ещё раз.
- Удаление секрета из репозитория не удаляет код у Worker. Это не страшно: использованный код уже никого не впустит.

## Откат

Откат — это выкладка более старого SHA, который на этом стенде уже был. Нужны `gh` и Node 26.

```sh
npm ci --ignore-scripts
node bin/rollback.ts prod          # что выкладывалось успешно
node bin/rollback.ts prod <sha>    # спросит подтверждение и запустит тот же workflow
```

**Миграции Durable Objects не откатываются. Данные внутри объектов тоже.** Возвращается только код.

- Если между версиями была миграция Durable Objects, `gate` откажет: старый код не знает о новом классе. Тогда чинят вперёд, новым коммитом. Cloudflare тоже [не откатывает через такую границу](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/#bindings).
- GitHub хранит проверки [400 дней](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/about-status-checks#retention-of-checks): SHA старше этого срока `gate` не пропустит.
- Если новый код успел изменить таблицы внутри объекта, `gate` этого не видит. Прежде чем откатывать, проверьте, что старый код читает новую базу.

## Токен и подготовка стендов

Токен принадлежит аккаунту Cloudflare, его создаёт Terraform в репозитории `infra`. Секреты `CLOUDFLARE_API_TOKEN`, `SETUP_CODE_TEST`, `SETUP_CODE_PROD` и переменную `CLOUDFLARE_ACCOUNT_ID` в этот репозиторий тоже записывает Terraform. Руками их никто не задаёт, `gh secret set` и `gh variable set` не запускает. Замена токена: в `infra`, по её документации.

Worker `radavod-test` один раз создан руками. Это нужно потому, что [право на отдельный Worker можно дать, только если он уже есть](https://developers.cloudflare.com/workers/authorization/workers/#grant-access-to-all-or-selected-workers), а права создавать Worker у токена нет. Перед первой выкладкой на `prod` так же должен появиться `radavod`.

Перед первой выкладкой на стенд owner проверяет DNS: зона `kruchenburger.dev` → **DNS** → **Records**, записей `radavod` и `radavod.stg` быть не должно. Wrangler в CI заменяет мешающую запись без вопроса, а [при CNAME домен не создаётся](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).

### Какие права нужны и почему

| Где                                        | Право                                            |
| ------------------------------------------ | ------------------------------------------------ |
| Workers, только `radavod-test` и `radavod` | **Editor**                                       |
| Zone, только `kruchenburger.dev`           | **Workers Routes**: Write (в списке бывает Edit) |

| Что делает выкладка                | Право                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Загружает код существующего Worker | [Editor на этот Worker](https://developers.cloudflare.com/workers/authorization/#use-granular-permissions-with-wrangler)                                                                                                                                                                           |
| Создаёт классы Durable Objects     | отдельного права нет, [достаточно права на Worker](https://developers.cloudflare.com/workers/authorization/durable-objects/)                                                                                                                                                                       |
| Загружает статику                  | часть выкладки Worker, [отдельного права в списке нет](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)                                                                                                                                                                  |
| Подключает домен                   | [Workers Routes Write на зону](https://developers.cloudflare.com/workers/authorization/workers/#routes-and-custom-domains). DNS и сертификат Cloudflare [создаёт сам](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#certificates), в том числе для `radavod.stg` |

Права DNS, SSL, KV, R2, D1, Account Settings и User токену не нужны. Editor даёт доступ и к [данным через Data Studio](https://developers.cloudflare.com/workers/authorization/durable-objects/#data-studio-access): утечка токена — это утечка древа.

Если шаг Upload to Cloudflare загрузил код, но упал с `Authentication error` на домене, в `infra` нужно дать **Editor** на все Workers аккаунта вместо двух. Причина: Cloudflare пишет, что [Custom Domains пока не поддерживают права на отдельный Worker](https://developers.cloudflare.com/workers/authorization/workers/#limitations).

## Чего защита не может

Организация на бесплатном тарифе GitHub. В приватном репозитории нет ни [защиты веток](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches), ни [секретов и правил окружений](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments). Отсюда следует:

- **Кто может сделать push в этот репозиторий, тот может прочитать токен**: достаточно ветки со своим workflow. Поэтому право записи только у owner. Это и есть настоящая граница.
- Проверки в `gate` защищают от ошибки, от запуска из ветки и от поддельной записи, но не от того, кто изменил `main` этого репозитория.
- Допуск к `prod` определяют по самому запуску `deploy.yml`: событие, коммит из `main`, входы в заголовке и результат пишет GitHub. Запись GitHub Deployments не используем: её может создать workflow из любой ветки. Если запуск удалён, выложите SHA на `test` ещё раз.
- `build` имеет право читать этот репозиторий. Вредная зависимость приложения может его унести, но секретов в нём нет.

- В **Actions** → **General** включены обязательные полные SHA у действий и **Workflow permissions**: Read. Не меняйте их обратно: это ограничивает и workflow из чужой ветки, хотя токен от него не прячет.

Снимает это платный тариф (GitHub Team): окружения с секретами и правило «только из `main`».

## Логи

Workers Logs хранят то, что пишет само приложение. Журнал запросов (`invocation_logs`) и трассировка выключены: адресов страниц, заголовков и тел запросов и ответов в логах нет. CPU смотрите в метриках Worker.

## Чего здесь не бывает никогда

- данных семьи: GEDCOM, копий, выгрузок, снимков экрана с древом, имён родни;
- токенов, кода установки, файлов `.env`, `.dev.vars` и файлов с секретами для `--secrets-file`;
- Account ID и Zone ID: номер аккаунта лежит в переменной репозитория;
- ответов сайта и логов Cloudflare, даже в issue и описаниях PR.

Код установки руками не задаётся, `wrangler secret put` не запускается: см. «Вход и код установки».
