# Référence de Brighella

Tout ce que le [README](../README.fr.md) ne détaille pas : installation, paramètres, droits de chaque agent et réglages.

## Prérequis

- Node.js 20 ou plus récent
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`), connecté
- [Codex CLI](https://github.com/openai/codex) (`codex`), connecté
- [Google Antigravity CLI](https://antigravity.google) (`agy`, modèles Gemini), connecté avec `agy login`
- facultatif : [Mistral Vibe CLI](https://github.com/mistralai/mistral-vibe) (`vibe`), connectée avec `vibe --setup`, seulement comme agent appelé
- facultatif : [Grok Build CLI](https://x.ai/cli) (`grok`), connectée avec `grok login`, seulement comme agent appelé, sur macOS et Linux
- facultatif : [GitHub Copilot CLI](https://github.com/github/copilot-cli) (`copilot`), connectée avec `copilot login`, seulement comme agent appelé
- au moins deux des trois : `setup` ne connecte que les CLI qu'il trouve, chacune avec les outils des autres agents installés (sans Antigravity, Claude Code n'a que `ask_codex` et Codex que `ask_claude`). Une CLI installée plus tard : connecte-toi, et les autres la proposent à leur prochain démarrage. Relance `setup` seulement pour qu'elle devienne maître à son tour.
- macOS, Linux ou Windows (PowerShell ou cmd ; WSL2 marche aussi). Sous Windows, Claude Code demande Git pour Windows.

Pourquoi Antigravity et pas Gemini CLI : Google remplace Gemini CLI par Antigravity (voir geminicli.com), et Gemini CLI n'accepte plus les comptes Google personnels gratuits ou Google One.

Brighella n'a aucune dépendance.

## Installation

```sh
npx brighella@latest setup     # ajouter --hook pour le verrou des modifications (voir Filets de sécurité)
npx brighella@latest doctor    # vérifier que tout est en place
```

`@latest` fait chercher la dernière version par npx, au lieu d'une version qu'il aurait gardée. Pour une version précise : `brighella@1.4.0`. L'adresse GitHub marche aussi : `npx github:BryanBoisleve/Brighella#semver:x setup`. Lancé par npx, `setup` copie Brighella dans `~/.local/share/brighella/<version>` (le cache de npx est temporaire) : les clients le lancent ensuite directement, sans téléchargement à chaque démarrage.

`setup` montre ce qu'il modifie et sauvegarde chaque fichier avant (`*.bak-brighella`) :

- Claude Code : un serveur MCP `brighella` (portée utilisateur) qui publie `ask_codex` et `ask_gemini`, et `MCP_TOOL_TIMEOUT` dans `~/.claude/settings.json` pour que les longs appels ne soient pas coupés ;
- Codex : un serveur MCP `brighella` dans `~/.codex/config.toml` qui publie `ask_claude` et `ask_gemini`, avec un délai assorti, et ses outils pré-approuvés (`codex exec` ne peut demander à personne) ;
- Antigravity : un serveur MCP `brighella` dans `~/.gemini/config/mcp_config.json` qui publie `ask_claude` et `ask_codex` (délai de 660 s au lieu de 180), et la règle `mcp(brighella/*)` dans `~/.gemini/antigravity-cli/settings.json` ;
- un fichier de réglages, `~/.config/brighella/config.json` (Windows : `%APPDATA%\brighella\config.json`).

Dans un terminal, `setup` pose ensuite les **questions de sécurité**. D'abord un profil :

- `careful` (prudent) : les agents ne font que lire, pas de web, mode patch pour les modifications, effort jusqu'à medium, 30 appels par heure et 200 par jour, Claude ne lit que dans le dossier.
- `balanced` (équilibré) : les réglages par défaut.
- `open` (libre) : effort jusqu'à xhigh, 5 tâches à la fois.

Puis, si tu veux, chaque réglage : écriture, patch, worktree, recherche web, arrière-plan, chemins interdits en plus, `strict_read`, agents proposés, effort maximal, appels par heure et par jour, tâches en parallèle, relecteur et repli par défaut. Pour les reposer : `brighella config security`.

### En plugin Claude Code

```
/plugin install brighella --marketplace BryanBoisleve/Brighella
```

Il apporte le serveur et les commandes `/brighella:` à Claude Code seulement : les autres CLI peuvent être appelées, mais pas diriger. Pour elles, pour le hook, la relecture automatique et les questions de sécurité, lance `setup` : il voit le plugin et n'ajoute rien en double.

### Après setup

1. **Quitte et rouvre chaque fenêtre de CLI** (Claude Code, Codex, Antigravity). Une fenêtre ouverte avant setup garde l'ancienne version.
2. **Avec `--hook`, approuve le hook dans Codex :** tape `/hooks`, ouvre `PreToolUse` et approuve « Brighella folder lock ». Codex l'ignore tant que ce n'est pas fait. S'il affiche 0 installé, ce Codex n'a pas été redémarré.
3. **Vérifie :** `npx brighella@latest doctor`. Il dit ce qu'il reste à faire, s'il reste quelque chose.

Les commandes ci-dessous s'écrivent `brighella ...`. Sans installation globale, utilise `npx brighella@latest ...`, ou `node Brighella/bin/brighella.mjs ...` depuis un clone git.

### Mettre à jour

Relance `npx brighella@latest setup --yes` (tes réglages sont gardés), ou `git pull` dans un clone git. Rouvre ensuite les CLI. Avec npx, le chemin du hook change avec la version : Codex redemande donc de l'approuver.

### Options

Seules les CLI trouvées sont configurées, chacune avec les outils des autres. Options :

- `--only claude|codex|gemini`
- `--hook` / `--no-hook`
- `--commands` / `--no-commands` : les commandes `/brighella:` de Claude Code (activées par défaut)
- `--auto-review` / `--no-auto-review` : voir [Relecture automatique](#relecture-automatique) (désactivée par défaut)
- `--dry-run`
- `--profile careful|balanced|open` : sans questions
- `--yes` : garde les réglages actuels
- `--wizard` : pose les questions même sans terminal

Mistral, Grok et Copilot sont proposés si leur CLI (`vibe`, `grok`, `copilot`) est trouvée. Ils ne sont jamais maîtres, seulement des agents que les autres peuvent appeler, et chacun reste **désactivé** tant que tu ne l'actives pas.

## Utilisation

Il suffit de demander, dans l'un ou l'autre :

> Demande à Codex de relire la gestion d'erreurs de src/server.ts et de lister les vrais bugs.

> Utilise ask_claude pour écrire les tests de parser.py, avec l'écriture autorisée.

Paramètres (identiques dans les deux sens) : `prompt` et `cwd` obligatoires ; `write` (écriture dans `cwd`, défaut false) ; `web_search` (défaut false) ; `session_id` pour reprendre une session ; `level`, `effort` et `model` (voir plus bas) ; `subagents` (Codex) ; `timeout_s` ; `background` pour obtenir un `job_id` tout de suite et lire le résultat avec `get_job`.

Autres paramètres :

- `patch` : l'agent modifie une copie jetable, ton dossier n'est jamais touché. Tu reçois le diff et un fichier patch (`git -C <dossier> apply <patch>`).
- `worktree` : dépôts git seulement. L'agent travaille dans son propre worktree, sur la branche `brighella/<job>`, sans verrouiller ton dossier.
- `review_by` : après une écriture qui a changé des fichiers, le diff est relu par cet agent, en lecture seule, et sa relecture est ajoutée à la réponse.
- `fallback` : une liste d'agents. Si l'agent échoue sur un quota ou une limite et n'a rien changé, la même tâche part au suivant.
- `expect` : jusqu'à 10 points qui doivent être vrais à la fin (voir [Résultats vérifiés](#résultats-vérifiés)), avec `max_tries` essais au plus.
- `images` : jusqu'à 5 images (png, jpg, gif, webp), en chemins absolus.
- `short` : la réponse revient en résumé, et `get_job` donne le tout.
- `preview` : n'envoie rien, montre l'agent, le modèle, l'effort, les droits et la taille, et avertit si la demande semble contenir une clé.
- `wait_on_quota` : avec `background`, si le quota est épuisé, le job attend son retour puis repart, `quota_wait_max_h` au plus. Ton réglage `fallback` ne sert alors pas ; les agents nommés dans l'appel avec `fallback` passent toujours d'abord. Il s'arrête si sa CLI est fermée ; tu peux alors le rejouer depuis `brighella watch`.

Outils en plus, dans chaque serveur :

- `ask_all(prompt, cwd, agents?)` : la même question à plusieurs agents en parallèle, en lecture seule, une section par agent.
- `ask_auto(prompt, cwd, level, kind, ...)` : une tâche pour l'agent qui s'en sort le mieux sur ton propre travail, voir [Banc d'essai et choix automatique](#banc-dessai-et-choix-automatique). `kind` vaut `fix`, `feature`, `review`, `test`, `docs` ou `question`.
- `ask_swarm(tasks, max_parallel?)` : plusieurs tâches `{ agent, prompt, cwd, write?, patch?, worktree?, review_by? }`, au plus `max_parallel` à la fois. `agent` peut valoir `"auto"`. Le swarm passe en arrière-plan si `allow_background` est activé et s'il y a plus de tâches que ça.
- `ask_team(mode, prompt, cwd, agents?, rounds?, patch?, role?)` : plusieurs agents ensemble sur une même question, sans jamais modifier ton dossier.
  - `mode="race"` (course) : tous partent en même temps, la première bonne réponse gagne, les autres sont arrêtés. Avec `patch=true`, c'est le premier diff qui gagne. Les agents arrêtés ont quand même consommé un peu de quota.
  - `mode="debate"` (débat) : 2 à 4 agents répondent, puis chacun lit les autres et dit ce qu'il garde ou change. `rounds` vaut 2 (défaut) ou 3. Cela coûte agents x tours appels.
  - `mode="jury"` : 2 à 4 agents répondent (ou font un patch, avec `patch=true`), puis notent de 0 à 10 les réponses des autres (juste, complète, simple) sans savoir de qui elles viennent. La note qu'un agent se donne ne compte pas. Brighella calcule le classement et signale les égalités. Cela coûte agents x 2 appels.
  - `mode="research"` (recherche) : 2 à 4 agents cherchent sur le web, chacun sans voir les autres, puis l'un d'eux écrit un seul rapport : la réponse, ce que plusieurs confirment, leurs désaccords, ce qui n'est pas vérifié, les sources. Brighella liste ensuite les adresses, dit quels agents ont donné chacune, et signale celles du rapport qu'aucune recherche n'a données. Cela dit qui a cité une source, pas qu'elle a raison. Cela coûte un appel par agent, plus un, et demande `allow_web_search`.
  - `mode="relay"` (relais) : des étapes dans l'ordre, chacune lisant les résultats précédents. Par défaut plan, code, relecture ; ou tes `steps`, 2 à 6 fois `{ agent, prompt, role?, level?, write?, pause? }`, où `agent` peut valoir `"auto"`. Dans un dépôt git, elles partagent un worktree sur sa propre branche. Une étape qui échoue arrête le relais et garde ce qui est fait. Pour approuver le plan, ou reprendre après un arrêt : [Relais qui attendent](#relais-qui-attendent).
- `run_recipe(name, input?, cwd)` : voir [Recettes](#recettes).
- `review_job(job_id, reviewer?, focus?)` : un autre agent relit, en lecture seule, ce qu'un job en écriture, patch ou worktree a modifié, et répond KEEP, FIX ou DISCARD avec les problèmes en fichier:ligne. Par défaut, le relecteur n'est pas l'auteur. `review_by` fait la même chose automatiquement, juste après l'écriture.
- `list_jobs` : les jobs en cours et récents de toutes les conversations.
- `get_job(job_id, wait_s?, offset?, cancel?)` : attend un job (simple, ask_all ou swarm), lit la suite d'une longue réponse, ou l'annule, même lancé par une autre conversation.

Niveaux : l'agent qui dirige choisit un `level` pour chaque tâche, qui fixe le modèle et l'effort de l'agent appelé.

| Niveau | Pour | Effort | Claude | Codex | Autres |
|---|---|---|---|---|---|
| `quick` | Recherches, questions simples, modifications mécaniques | `low` | `haiku` | le `luna` le plus récent de ton compte | modèle par défaut |
| `standard` (défaut) | Code courant, tests, relectures ordinaires | ton réglage `effort` | modèle par défaut | modèle par défaut | modèle par défaut |
| `deep` | Bugs difficiles, sécurité, architecture | `high`, ou `max_effort` s'il est plus bas | `opus` | l'`astra` le plus récent de ton compte | modèle par défaut |

`max_effort` vaut `medium` au départ : pour aller plus haut, `brighella config set max_effort high`. `effort` et `model` remplacent le choix du niveau pour un appel. Pour choisir les modèles toi-même : `model_quick` et `model_deep` ; si seul `model` est réglé, il sert à tous les niveaux. Une session reprise garde son premier modèle. Pour Gemini et Mistral, le modèle affiché est celui demandé ou celui de leurs réglages, car leur CLI ne l'indique pas.

Rôles : `role` ajoute une consigne toute prête avant la demande, dans `ask_<agent>`, `ask_all`, `ask_team` et les tâches d'un swarm. Fournis : `reviewer`, `security`, `tester`, `skeptic`, `architect`, `simplifier`, `debugger`, `teacher`. Pour ajouter le tien, écris la consigne dans `~/.config/brighella/roles/<nom>.md` (Windows : `%APPDATA%\brighella\roles`). `brighella roles` les liste. Un rôle ne change jamais ce qu'un agent peut lire ou écrire.

Commandes dans Claude Code, ajoutées par `setup` (sauf avec `--no-commands`) : `/brighella:ask`, `/brighella:review`, `/brighella:debate`, `/brighella:race`, `/brighella:jury`, `/brighella:relay`, `/brighella:auto`, `/brighella:patch`, `/brighella:split`, `/brighella:recipe`, `/brighella:jobs` et `/brighella:watch`.

### Résultats vérifiés

`expect` prend une liste de points, par exemple `["parse('') renvoie null", "aucune nouvelle dépendance"]`. Quand l'agent a fini, un autre compare chaque point à la réponse et au diff, en lecture seule, et rend `PASS` ou `FAIL` avec une raison. Un point sans verdict clair est marqué `NOT CHECKED`, jamais rempli. Si un point échoue, l'agent reçoit la liste et reprend sa session, `max_tries` essais en tout. La réponse commence par le tableau, y compris ce qui n'est toujours pas rempli.

C'est l'avis d'un second modèle, pas une preuve : il ne lance aucun test.

### Banc d'essai et choix automatique

Quel agent est le meilleur sur *ton* travail ? Donne-leur les mêmes tâches, à partir du même code, et compte.

```sh
brighella bench add <job_id> --name fix-dates --expect "parse('') renvoie null"
brighella bench add <job_id> --test "npm test" --protect test      # jugé par une commande à toi
brighella bench add --prompt "Où le cache est-il vidé ?" --kind question --expect "cite src/cache.mjs"
brighella bench run                       # toutes les tâches, sur tous les agents : le nombre d'appels est montré avant
brighella bench run fix-dates --agents codex,gemini --level deep
brighella bench                           # tâches et résultats. Aussi : show, remove, results --json
brighella bench history                   # l'évolution des résultats dans le temps (--json)
```

- `add` reprend la demande d'un ancien job et le code dont il est parti (ce commit est gardé jusqu'à `remove`). Pour un job en lecture seule, dont le code n'est pas enregistré, c'est le dossier tel qu'il est maintenant : `--commit` donne un autre départ. Le bouton **Keep as a test** de la page fait pareil, sans commande de test.
- Avec `--test`, c'est la commande qui décide : code de sortie 0, c'est réussi. Elle tourne d'abord sur le code de départ : si elle y passe déjà, ne peut pas tourner ou dépasse son temps, la tâche est laissée de côté sans aucun appel. `--protect` remet des fichiers comme avant juste avant le test, pour qu'aucun agent ne réussisse en les modifiant. Il faut `bench_commands=true` et ton accord dans le terminal : lis d'abord [SECURITY.md](../SECURITY.md#the-bench-and-its-test-commands).
- Sans `--test`, un autre agent vérifie chaque point `--expect`. Un point non vérifié n'est pas réussi.
- Un agent qui dépasse le temps ou ne change rien échoue. Un agent sans quota n'est pas compté.
- Un seul résultat compte par agent et par tâche, le dernier. `bench history` montre aussi les précédents : la réussite de chaque passage et le modèle utilisé. Deux passages ne sont comparés que sur leurs tâches communes, inchangées depuis. Modifier une tâche écarte ses anciens résultats. Un lancement fait au plus `bench_max_calls` appels (30), vérifications comprises.
- Aucun agent ne peut lancer le banc : il n'existe que dans le terminal et sur la page.

`ask_auto` écarte les agents éteints, celui qui dirige, ceux qui ne peuvent pas faire la tâche et ceux dont le quota est connu comme épuisé. Il compare ensuite les autres sur les tâches du banc de ce `kind`, sinon sur tout le banc, sinon sur les relectures et les points d'`expect` des 90 derniers jours. Il prend le premier de ces niveaux où deux agents ont au moins 3 résultats chacun (pour le banc : sur les mêmes tâches) et préfère le plus rapide à égalité. Un agent qui en a moins se place au milieu : après un bon, avant un qui échoue souvent. Sans assez de résultats, il garde l'ordre habituel et le dit. Les suivants prennent le relais en cas de quota épuisé. Aucun modèle n'est appelé pour choisir, et `preview` montre le choix. Quelques résultats donnent un indice, pas une preuve : les nombres sont toujours affichés.

### Relais qui attendent

Avec `approve_plan=true`, ou `pause: true` sur une étape (arrêt *avant* la suivante), un relais s'arrête, montre ce qui est fait et attend. Pour continuer :

- dis-le à ton agent, qui appelle `ask_team` avec `mode="relay"`, `resume=<job_id>` et ta réponse dans `note` ;
- `brighella resume <job_id> "reste simple"`, avec `--plan fichier` pour remplacer la dernière étape par ta version ;
- sur la page, où le plan peut être modifié.

Un relais coupé (terminal fermé, ordinateur éteint, quota épuisé, étape en échec) reprend de la même façon, à la dernière étape finie. Ce que l'étape coupée avait écrit est retiré du worktree et gardé sous `refs/brighella/<job>-interrupted`. La reprise est refusée si le worktree a disparu ou a changé depuis, ou si le relais tourne encore. Avec `keep_prompts=false`, seul un relais qui t'attend ou qui a été coupé peut continuer, pas celui dont une étape a échoué.

### Mémoire de projet

Un court texte (4 000 octets au plus) que chaque agent reçoit à chaque appel sur le projet : comment lancer les tests, ce qu'il ne faut pas toucher, les conventions.

```sh
cd mon-projet
brighella memory add "Les tests se lancent avec npm test. Ne jamais modifier dist/."
brighella memory            # afficher. Aussi : edit, forget <ligne>, forget --all
```

Elle est rangée dans `~/.config/brighella/memory/`, hors du dépôt, et vaut pour les worktrees du projet. Les agents qui notent dans un jury ne la reçoivent pas. Avec `memory_suggest=true`, un agent peut proposer une ligne à la fin de sa réponse. Elle attend, sans servir, jusqu'à `brighella memory accept <id>` ou `reject <id>`, ou le bouton de la page.

### Recettes

Un appel préparé une fois pour toutes : `pre-release` (tous relisent les changements en cours), `build-and-check` (plan, code, relecture), `second-opinion` (débat sur une décision), `find-bug` (plusieurs agents cherchent la cause, un jury classe leurs réponses), `research` (plusieurs agents cherchent sur le web, un seul rapport avec les sources).

Lance-les avec `/brighella:recipe` dans Claude Code, en le demandant à ton agent, ou avec `brighella run <nom> "de quoi il s'agit"` dans un terminal. `brighella recipes` les liste. Les tiennes vont dans `~/.config/brighella/recipes/<nom>.json` (Windows : `%APPDATA%\brighella\recipes`) : voir l'exemple de la [référence anglaise](REFERENCE.md#recipes).

### Relecture automatique

`brighella setup --auto-review` ajoute un hook à Claude Code. Quand Claude termine un tour en laissant des changements non commités dans un dépôt git, un autre agent les relit. Si tout va bien, tu ne vois rien. Sinon, Claude reçoit les problèmes et continue. C'est désactivé par défaut, car chaque relecture consomme le quota de cet agent.

- Une relecture par tour où Claude a modifié quelque chose ou lancé une commande, jamais deux fois pour les mêmes changements, et `auto_review_per_day` au plus (20).
- `auto_review_by` choisit le relecteur. S'il n'est pas disponible, le premier autre agent s'en charge.
- Si la relecture échoue ou dépasse 5 minutes, Claude s'arrête comme d'habitude.

### Suivi

```sh
brighella watch   # page locale (127.0.0.1, jeton aléatoire) : voir plus bas
brighella usage   # appels, réussite, délais dépassés, quotas, durée médiane, p90 et totale, tokens, coût et modèles, par agent (--days N, --json ; alias : stats)
brighella digest  # ce qui a marché, ce qui a échoué et pourquoi, face à la période d'avant (--days 7, --json)
brighella tasks   # tes tâches planifiées : voir plus bas
brighella resume <job_id> # continue un relais
brighella open <job_id>   # reprend à la main la session d'un appel, dans la CLI de l'agent
```

La page s'ouvre toute seule une fois, au premier appel qui lance un agent. Ensuite : `/brighella:watch`, ou demande à ton agent d'ouvrir la page de Brighella, ou lance `brighella watch`. Pour l'avoir à chaque session, ou jamais, change `open_dashboard` (`once`, `always`, `never`) ou le choix en bas de la page. Toutes les conversations partagent la même page. Celle qui s'est ouverte seule s'arrête après environ dix minutes sans onglet, sauf si un job lancé depuis elle tourne encore ou si une [tâche planifiée](#tâches-planifiées) est active ; un onglet resté ouvert affiche alors « Not connected ».

Sur la page de `brighella watch`, **Show charts** dessine les appels par jour, la réussite, la vitesse et les tokens de chaque agent, et le banc d'essai. Passe sur une barre, ou va dessus avec Tab, pour voir ses nombres. Les relais qui t'attendent sont en haut ; le banc et la mémoire de projet sont en bas.

Ouvre un job pour voir sa réponse, ses changements, ses étapes (**Play** les déroule) et ce qui lui a été demandé. De là, tu peux :

- **appliquer** le changement d'un job en patch ou en worktree (**Apply the change**), puis l'**annuler** (**Undo the change**). Les deux sont refusés, sans toucher à rien, si ces fichiers ont changé depuis ;
- le **rejouer** (**Replay**) avec le même agent ou un autre, à un autre niveau, après un aperçu. Un appel qui modifiait des fichiers est rejoué en patch ;
- le **garder comme tâche du banc** (**Keep as a test**) ;
- **donner ton avis** (**Good** / **Bad**), comme `brighella rate <job_id> good|bad|clear`. Il remplace la relecture automatique de ce job dans les nombres et dans `ask_auto`. Aucun agent ne peut noter.

**On your own tasks** compte, par agent et par modèle, les courses et jurys gagnés, les relectures KEEP, FIX ou DISCARD, les points d'`expect` remplis et les changements appliqués. Avec peu de cas, cela dit peu : les nombres sont toujours affichés. Un job lancé depuis la page tourne dans `brighella watch` : fermer la page dans le terminal l'arrête.

Réglages liés : `open_dashboard`, `chat`, `bench_commands`, `bench_max_calls`, `memory_suggest`, `notify` (notification quand un job de plus d'une minute se termine, sur macOS, Linux et Windows, désactivée par défaut), `keep_prompts` (garder ce qui a été demandé, pour pouvoir rejouer), `short_answers`.

Les sessions Codex lancées par Brighella sont archivées après chaque appel, pour ne pas remplir ta liste Codex (réglage `archive_sessions`). Elles peuvent toujours être reprises. `brighella open` les rouvre avec les bons droits, en lecture seule sauf avec `--write`. Ouvertes depuis la liste de Codex, elles échouent avec « Could not load saved permission profile `brighella` ».

### Chat

L'onglet **Chat** de la page montre les conversations de chaque CLI sur cette machine : Claude Code, Codex, Antigravity, Vibe, Grok et Copilot, pour ceux qui sont activés. La page demande avant de les lire la première fois (`chat`). Celles des sites (chatgpt.com, claude.ai, gemini.google.com) n'y sont pas.

- **C'est une seule conversation, pas une copie.** Ce que tu écris dans la CLI apparaît sur la page après quelques secondes. Ce que tu écris sur la page est là quand tu rouvres la conversation dans la CLI : **Copy command** donne la commande (pour PowerShell sous Windows).
- **Une fenêtre à la fois.** Tant que la conversation est ouverte dans un terminal, la page la montre sans y écrire. Quand Brighella ne peut pas le savoir (sous Windows, pour certaines CLI), il te le demande. Codex peut garder une conversation quelques minutes après sa fermeture. Si quelque chose a été ajouté depuis l'affichage, le message ne part pas et la page montre ce qui est nouveau.
- **Droits.** L'IA peut lire le dossier de la conversation, pas le modifier, sauf si tu choisis **Can edit files**. Les limites sont celles de tout appel (`deny_paths`, `max_effort`, appels par heure...), et le bas de la réponse donne la commande d'annulation. La mémoire de projet et `short_answers` ne sont pas ajoutés : l'IA ne reçoit que tes mots.
- **Send to another AI** ouvre là-bas une nouvelle conversation. Tu choisis ce qui est envoyé :
  - **toute la conversation** : ce que toi et la première IA avez dit, sans ce que ses outils ont renvoyé. Au-delà de 300 000 octets, le milieu est retiré et la page dit combien de messages. Elle dit aussi quand un élément était trop gros pour être lu ;
  - **un résumé**, écrit par l'IA de la conversation : le but, les décisions, ce qui est fait, ce qui reste. Il coûte un appel de plus à cette IA, dans une session à part. Tu le lis, et tu le modifies si tu veux, avant l'envoi. Des détails peuvent se perdre ;
  - **un résumé écrit par l'IA qui prend la suite**, pour quand la première n'a plus de quota. Elle lit alors toute la conversation une fois.

  Tu vois d'abord la taille et le fournisseur qui recevra le texte, avec un avertissement si quelque chose ressemble à une clé. La première conversation ne change pas.
- **Plus de quota ?** La page dit quand il revient, si la CLI l'a indiqué, et propose les autres IA. Ton message te suit : dans une nouvelle conversation, il est simplement posé à l'autre IA ; sinon la conversation part aussi, avec un résumé écrit par celle qui prend la suite.
- **Fichiers.** Colle, dépose ou choisis des fichiers de tout type, dix par message, dont cinq images, 100 Mo chacun (10 Mo pour un png, jpg, gif ou webp).
  - *Texte, Word, Excel, PowerPoint, OpenDocument* : le texte part dans le message, avec toutes les IA. Les images et la mise en page d'un document ne partent pas. Une formule Excel est donnée par son dernier résultat, ou telle qu'elle est écrite si elle n'en a pas. Le texte d'un document est coupé après 2 millions de caractères, et le message le dit.
  - *PDF* : Claude reçoit le fichier (son texte avec `strict_read`). Les autres reçoivent son texte, extrait par macOS, ou par `pdftotext` (poppler) là où il est installé. Sans l'un ni l'autre, et pour un PDF scanné, les autres reçoivent seulement son emplacement, comme le dernier cas ci-dessous.
  - *Archives* : zip, tar et gz partout ; 7z, rar, xz, bz2, zst et cab avec le `tar` fourni par macOS et Windows, ou avec `bsdtar` (libarchive-tools) sur Linux. L'IA reçoit les noms de ce qu'elles contiennent (500 au plus) et le texte de leurs fichiers, 100 Ko en tout, les plus courts d'abord. Les fichiers Word, Excel, PowerPoint et PDF qui s'y trouvent sont lus aussi, ainsi que les archives dans l'archive, sur trois niveaux. Les fichiers nommés dans `deny_paths` sont laissés de côté, quelle que soit la profondeur, et l'archive elle-même n'est alors pas donnée. Une archive qui ne s'ouvre pas (abîmée, protégée par un mot de passe, plus de 20 000 fichiers...) est refusée : Brighella ne pourrait pas dire si elle contient des fichiers protégés.
  - *Images* : png, jpg, gif et webp, avec Codex, Claude, Gemini et Copilot. Sur macOS, HEIC, TIFF et BMP sont convertis en JPEG. Mistral et Grok n'ouvrent que les images qui sont dans le dossier.
  - *Tout le reste* (audio, vidéo, bases de données...), et les textes trop longs pour le message : Claude, Codex et Gemini reçoivent l'emplacement du fichier. Qu'ils puissent l'ouvrir dépend du type : Codex peut y lancer des commandes. Mistral, Grok et Copilot n'ouvrent que ce qui est dans le dossier, et la page le dit au lieu d'envoyer. Claude et Codex aussi, avec `strict_read`.
  - Tous les textes d'un message se partagent 200 Ko sur macOS, 84 Ko sur Linux et 16 Ko sur Windows, où une ligne de commande est plus courte.
  - `.doc` et `.rtf` ne sont lus que sur macOS. Ailleurs, un `.rtf` part tel quel.

  Un fichier dont le nom est dans `deny_paths` est refusé. Les copies sont gardées avec les jobs, pendant `retention_days`.
- **Chercher dans les messages.** Écris dans la recherche, puis **Search in the messages of every AI**. La page lit les conversations sur ton disque, sans quota, quels que soient les accents et les majuscules. Elle s'arrête après 20 secondes ou 40 conversations, les plus récentes d'abord, et le dit.
- **La page.** Modèle, effort, droits et dossier sont dans le panneau de gauche, qui peut être masqué. **Other...** permet d'écrire un modèle absent de la liste. Entrée envoie, Maj + Entrée va à la ligne.
- Rien n'est envoyé, donc aucun quota n'est utilisé, avant que tu appuies sur **Send**.

| CLI | Sur la page | À savoir |
|---|---|---|
| Claude Code | lire, continuer, créer | Une conversation commencée sur la page n'est pas dans la liste de `/resume` : utilise la commande. |
| Codex | lire, continuer, créer | Brighella baisse les droits pour son message, puis remet les réglages de la conversation. Si cela échoue, la page le dit et réessaie à son prochain démarrage. Une conversation qui utilise un profil de permissions à toi peut seulement être lue et transmise. Celles commencées sur la page peuvent être rangées par Codex avec celles des programmes : utilise la commande. |
| Antigravity | lire, continuer, créer | |
| Vibe | lire, continuer, créer | Le modèle est celui de tes réglages Vibe. |
| Copilot | lire, continuer, créer | |
| Grok | lire, continuer, créer | Grok ne reprend une conversation que dans le bac à sable où elle a commencé. Pour tes propres conversations, la page dit ce que cela change et te demande d'accepter, une fois pour chacune : Grok tourne alors avec tes réglages et tes hooks Grok, et les limites tiennent par ses règles, sans le bac à sable du système derrière. Celles commencées sur la page gardent le bac à sable, et restent sur la page. |

Les conversations lancées par des programmes, appels de Brighella compris, sont masquées tant que tu ne les demandes pas. Le format de ces fichiers appartient à chaque CLI et peut changer : une conversation que Brighella ne sait pas lire n'est pas présentée comme complète.

#### Une question à plusieurs IA

Choisis **Several AIs** dans la liste des IA, coches-en au moins deux, avec un modèle pour chacune si tu veux, et pose ta question. Les réponses arrivent côte à côte : **Go on with** ouvre la conversation de celle que tu préfères. Chaque réponse coûte un appel, et `max_parallel` limite combien tournent en même temps. Elles peuvent lire le dossier, pas le modifier, et ne reçoivent pas tes outils. La question est une nouvelle conversation dans chaque CLI.

#### Tes outils et tes skills dans le chat

Par défaut, une IA appelée depuis le chat n'a aucun de tes serveurs MCP, sauf Codex, qui charge les siens. Coche **Use my tools and skills** dans le panneau, puis ce que cette IA peut utiliser. **Chaque IA peut utiliser ceux des autres** : un serveur réglé dans Codex marche avec Mistral, un skill de Claude Code avec Copilot.

| Quoi | Quelles IA | Comment |
|---|---|---|
| Serveurs avec une commande, ou une adresse et une clé dans les réglages d'une CLI | les six | La page lance ou joint le serveur elle-même. |
| Services auxquels tu es connecté par Claude Code (connecteurs claude.ai comme Gmail ou Google Drive, plugins) | les six | Claude Code garde la connexion, donc c'est Claude qui agit. Claude s'en sert directement. Les autres IA le demandent à Claude par la page : cela fait un appel de plus sur ton abonnement Claude, et Anthropic voit la demande. |
| Skills des CLI, et des plugins Claude Code activés | les six | L'IA cherche un skill et le lit. Ses scripts ne sont pas lancés. |

- **Tu dis oui à chaque action.** Un outil que son serveur déclare en lecture seule tourne tout de suite. Pour tout autre, la page montre l'outil et ce qu'il va recevoir, avec **Allow**, **Allow in this conversation** et **Refuse**. Pour les services de Claude, la lecture demande aussi, sauf si tes propres permissions Claude Code autorisent déjà l'outil. Sans réponse après dix minutes, l'action n'est pas faite.
- Ces serveurs agissent **en dehors du dossier**, quels que soient les droits du message : envoyer un mail n'est pas modifier un fichier.
- Ce qu'un outil renvoie va au fournisseur de l'IA qui s'en sert.
- Le choix se refait pour chaque conversation. Rien n'est coché d'avance. **Keep this choice for another time** lui donne un nom, « Mail et agenda » par exemple, pour le recocher d'un clic. Il ne donne jamais un oui d'avance.
- Pas possible : les serveurs qui utilisent l'ancien transport SSE, ceux auxquels une autre CLI que Claude Code est connectée avec son propre compte, et les serveurs d'un projet (`.mcp.json`). Tes propres conversations Grok ne peuvent pas utiliser tes outils : envoie-les vers une nouvelle.
- Gemini les reçoit par le serveur Brighella d'Antigravity : il faut `brighella setup`, en 1.3.0 ou plus récent.
- Quand un service de Claude est coché, Claude ne charge pas les réglages du projet, qui pourraient autoriser un outil sans demander. Il lui est dit de lire `CLAUDE.md`.

### Tâches planifiées

Sur la page, **Scheduled tasks** fait faire la même chose à une IA, aux jours et à l'heure que tu choisis : lire les commits de la veille, chercher une information chaque lundi. Tu choisis l'IA, le modèle, le dossier, et si elle peut chercher sur le web.

- **Elle peut proposer des modifications, si tu le coches.** Elle travaille alors sur une copie du projet (il faut un dépôt git). La modification attend en haut de la page : lis-la, puis **Apply** ou **No, thanks**. Rien n'est écrit dans le dossier avant.
- Elle ne reçoit jamais tes serveurs MCP ni tes skills. Un agent ne peut ni créer ni lancer une tâche : seulement toi, sur la page ou avec `brighella tasks`.
- **C'est la page qui les lance**, donc l'ordinateur doit être allumé. Tant qu'une tâche est active, la page une fois ouverte reste en arrière-plan. Après un redémarrage, ta prochaine session Claude Code, Codex ou Antigravity la relance, sans fenêtre. Rien n'est installé dans le système.
- Une tâche manquée de moins de 12 heures tourne quand la page revient. Au-delà, elle est marquée manquée. Elle ne tourne jamais deux fois pour la même heure.
- Chaque passage utilise ton quota, avec tes limites habituelles. `notify` te prévient quand l'une est finie, quelle que soit sa durée.

```sh
brighella tasks             # la liste
brighella tasks run <id>    # maintenant. Aussi : on, off, remove
```

## Ce que l'agent appelé peut faire

- Mistral (Vibe) : **pas de bac à sable système**, les limites ne tiennent que par la CLI Vibe. Aucun shell n'est jamais autorisé. En lecture seule, `write_file` et `edit` sont aussi désactivés ; avec `write=true`, l'écriture est autorisée, et `outside_workdir = "deny"` empêche de sortir du dossier. Les chemins interdits (`deny_paths`) sont refusés, et le web aussi sans `web_search=true`. Mistral est désactivé par défaut. À n'activer que pour du code que tu acceptes d'envoyer à Mistral : `brighella config set mistral.enabled true`. Connecte-toi une fois avec `vibe --setup` (ton compte Mistral, ou une clé d'API).
- Grok : **bac à sable système** (macOS et Linux ; refusé sous Windows, où sa CLI n'en a pas). Il ne lit que `cwd`, n'écrit dans `cwd` qu'avec `write=true`, et les `deny_paths` sont refusés par le système. Pas de shell, pas de serveur MCP. Pour chercher dans les fichiers, il lui faut `rg` (ripgrep) ; sans lui, il peut seulement les lire et les lister. S'il demande quelque chose qu'aucune règle ne prévoit, comme un lien qui sort de `cwd`, sa CLI arrête l'appel, et la réponse le dit. Désactivé par défaut : `brighella config set grok.enabled true`.
- Copilot : **pas de bac à sable système**, les limites ne tiennent que par la CLI Copilot. Il ne lit que `cwd`, n'y écrit qu'avec `write=true`, et les `deny_paths` sont refusés. Pas de shell, aucun programme lancé, donc pas de recherche dans le contenu des fichiers. Désactivé par défaut : `brighella config set copilot.enabled true`.

- Lecture seule par défaut. `write=true` : écriture limitée à `cwd`.
- Codex : profil de permissions (`:read-only` ou `:workspace`), commandes sans réseau, chemins sensibles (`deny_paths`) refusés par le bac à sable (Codex 0.180 ou plus récent). Les autres fichiers hors de `cwd` restent lisibles, sauf avec `strict_read`.
- Claude : Read, Grep et Glob ; Edit et Write en plus avec `write=true`, acceptés dans `cwd` seulement ; pas de shell ; chemins sensibles refusés (`deny_paths`) ; lecture limitée à `cwd` avec `strict_read`.
- Gemini (Antigravity) : lecture seule par défaut (écritures et commandes refusées par des règles explicites) ; avec `write=true`, mode `accept-edits` limité à `cwd`, commandes dans le bac à sable du terminal sans réseau ; chemins sensibles refusés ; aucun serveur MCP.
- Toute demande de permission est refusée automatiquement. Chez Gemini, une telle demande arrête l'exécution : Brighella transforme donc tout ce qu'il refuse en règles explicites, et une écriture hors de `cwd` arrête l'appel sans rien écrire, avec un message qui le dit.

Détails dans [SECURITY.md](../SECURITY.md).

## Filets de sécurité

- **Verrou par dossier** : un appel en écriture verrouille son dossier (et ses parents et sous-dossiers) pour toutes les conversations de la machine. Les autres attendent jusqu'à `lock_wait_s`, puis reçoivent « Folder busy ». La lecture seule n'est jamais bloquée.
- **Hook de modification (facultatif, `setup --hook`)** : les modifications du maître sont bloquées pendant qu'un agent écrit dans ce dossier : Claude Code (Edit, Write), Codex (`apply_patch`) et Antigravity (`write_file`, `edit_file`). Codex ignore le hook tant que tu ne l'as pas approuvé (voir [Après setup](#après-setup)). Les commandes de terminal qui écrivent des fichiers ne sont pas couvertes.
- **Modes patch et worktree** : l'agent travaille dans une copie, et tu décides de ce que tu appliques. Les fichiers ignorés par git (`node_modules`, `.env`...) ne sont pas dans un worktree. L'appel est refusé si git suit des fichiers d'un dossier interdit : ils seraient dans la copie.
- **Relecture croisée** : avec `review_by`, un autre agent relit chaque diff avant que tu le gardes.
- **Sauvegarde** : avant un appel en écriture dans un dépôt git, un instantané est rangé sous `refs/brighella/<job>` sans toucher ton index ni ton arbre de travail. La réponse liste les fichiers ajoutés, modifiés et supprimés, avec la commande `git restore` qui remet ces fichiers en place.
- **Annulation** : arrêter l'appel dans ton client tue l'agent et ses processus enfants, et libère le verrou.
- **Pas de boucle** : un agent lancé par Brighella ne peut pas rappeler Brighella (`max_depth`).
- **Longues tâches** : progression affichée, mode `background`, réponses complètes gardées sur disque et lues par pages.

## Réglages

Modifiables à tout moment, pris en compte dès l'appel suivant, sans redémarrage :

```sh
brighella config                              # menu interactif
brighella config list                         # chaque valeur et sa source
brighella config set codex.allow_write false  # Claude ne peut plus faire écrire Codex
brighella config set claude.model sonnet      # Codex appelle Claude avec Sonnet
brighella config reset codex.allow_write
```

Une clé sans préfixe vaut pour tous les agents ; `codex.<clé>`, `claude.<clé>`, `gemini.<clé>`, `mistral.<clé>`, `grok.<clé>` et `copilot.<clé>` valent quand cet agent est celui qu'on appelle. Les variables `BRIGHELLA_<CLÉ>` et `BRIGHELLA_<AGENT>_<CLÉ>` passent avant le fichier. Les arguments d'un appel ne peuvent jamais dépasser les plafonds `allow_*` et `max_*`. La liste complète des réglages est dans la [référence anglaise](REFERENCE.md#settings).

## Désinstallation

```sh
npx brighella@latest uninstall
```

Retire les enregistrements, les hooks et la copie, et remet comme avant les fichiers modifiés par `setup`. Le fichier de réglages est gardé.
