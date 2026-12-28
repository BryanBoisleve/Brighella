# Brighella

**Claude Code, Codex CLI et Google Antigravity (Gemini), chacun agent des autres, par MCP.** N'importe lequel peut être le maître et appeler les autres : Claude Code reçoit `ask_codex` et `ask_gemini`, Codex reçoit `ask_claude` et `ask_gemini`, Antigravity reçoit `ask_claude` et `ask_codex`. L'agent appelé travaille vraiment (il lit les fichiers, les modifie si on l'autorise, garde sa session), avec les mêmes règles de sécurité dans tous les sens. Deux des trois CLI suffisent. Mistral (Vibe CLI) peut s'ajouter comme agent appelé, avec une protection plus faible : il n'a pas de bac à sable système et il est désactivé par défaut.

[English version](README.md) · **Installation par un agent IA : donne-lui [docs/INSTALL.md](docs/INSTALL.md).**

```
Claude Code ─ask_codex / ask_gemini─▶ Brighella ─▶ codex exec | agy --print
Codex CLI   ─ask_claude / ask_gemini─▶ Brighella ─▶ claude -p  | agy --print
Antigravity ─ask_claude / ask_codex──▶ Brighella ─▶ claude -p  | codex exec
```

Pour demander un second avis, confier une tâche annexe à l'autre agent, ou laisser chaque modèle faire ce qu'il fait le mieux, avec tes abonnements Claude, ChatGPT et Google existants. Pas de clé d'API, aucun coût en plus du quota de tes abonnements.

**Nouveautés de la 0.4 :**

- `ask_all` : la même question à plusieurs agents à la fois, réponses côte à côte.
- `ask_swarm` : plusieurs tâches en parallèle, chacune avec son agent et son dossier ; les tâches qui écrivent dans le même dépôt ont chacune leur worktree.
- `patch=true` : l'agent modifie une copie jetable et tu reçois un patch à appliquer.
- `worktree=true` : l'agent travaille sur sa propre branche git.
- `review_by` : le diff obtenu part à un autre agent pour relecture.
- `fallback` : en cas de quota épuisé, la tâche passe à l'agent suivant.
- Mistral (Vibe CLI) comme agent appelé facultatif, `ask_mistral`.
- `brighella watch` : une page locale avec tous les jobs et un bouton stop.
- `brighella usage` (alias `stats`) : en plus du temps, des tokens et du coût, le taux de réussite, les délais dépassés, les quotas, la médiane et le p90.
- Des questions de sécurité à l'installation.

## Prérequis

- Node.js 20 ou plus récent
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`), connecté
- [Codex CLI](https://github.com/openai/codex) (`codex`), connecté
- [Google Antigravity CLI](https://antigravity.google) (`agy`, modèles Gemini), connecté avec `agy login`
- facultatif : [Mistral Vibe CLI](https://github.com/mistralai/mistral-vibe) (`vibe`), avec une clé d'API (`vibe --setup`, ou `MISTRAL_API_KEY`), seulement comme agent appelé
- au moins deux des trois : `setup` ne connecte que les CLI qu'il trouve, chacune avec les outils des autres agents installés (sans Antigravity, Claude Code n'a que `ask_codex` et Codex que `ask_claude`). Une CLI installée plus tard : connecte-toi, et les autres la proposent à leur prochain démarrage. Relance `setup` seulement pour qu'elle devienne maître à son tour.
- macOS, Linux ou Windows (PowerShell ou cmd ; WSL2 marche aussi). Sous Windows, Claude Code demande Git pour Windows.

Pourquoi Antigravity et pas Gemini CLI : Google remplace Gemini CLI par Antigravity (voir geminicli.com), et Gemini CLI n'accepte plus les comptes Google personnels gratuits ou Google One.

Brighella n'a aucune dépendance.

## Installation

```sh
npx github:BryanBoisleve/Brighella setup     # ajouter --hook pour le verrou des modifications (voir Filets de sécurité)
npx github:BryanBoisleve/Brighella doctor    # vérifier que tout est en place
```

Une fois le paquet publié sur npm, `npx brighella setup` fera la même chose. Lancé par npx, `setup` copie Brighella dans `~/.local/share/brighella/<version>` (le cache de npx est temporaire) : les clients le lancent ensuite directement, sans téléchargement à chaque démarrage.

`setup` montre ce qu'il modifie et sauvegarde chaque fichier avant (`*.bak-brighella`) :

- Claude Code : un serveur MCP `brighella` (portée utilisateur) qui publie `ask_codex` et `ask_gemini`, et `MCP_TOOL_TIMEOUT` dans `~/.claude/settings.json` pour que les longs appels ne soient pas coupés ;
- Codex : un serveur MCP `brighella` dans `~/.codex/config.toml` qui publie `ask_claude` et `ask_gemini`, avec un délai assorti, et ses outils pré-approuvés (`codex exec` ne peut demander à personne) ;
- Antigravity : un serveur MCP `brighella` dans `~/.gemini/config/mcp_config.json` qui publie `ask_claude` et `ask_codex` (délai de 660 s au lieu de 180), et la règle `mcp(brighella/*)` dans `~/.gemini/antigravity-cli/settings.json` ;
- un fichier de réglages, `~/.config/brighella/config.json`.

Dans un terminal, `setup` pose ensuite les **questions de sécurité**. D'abord un profil :

- `careful` (prudent) : les agents ne font que lire, pas de web, mode patch pour les modifications, effort jusqu'à medium, 30 appels par heure et 200 par jour, Claude ne lit que dans le dossier.
- `balanced` (équilibré) : les réglages par défaut.
- `open` (libre) : effort jusqu'à xhigh, 5 tâches à la fois.

Puis, si tu veux, chaque réglage : écriture, patch, worktree, recherche web, arrière-plan, chemins interdits en plus, `strict_read`, agents proposés, effort maximal, appels par heure et par jour, tâches en parallèle, relecteur et repli par défaut. Pour les reposer : `brighella config security`.

### Après setup

1. **Quitte et rouvre chaque fenêtre de CLI** (Claude Code, Codex, Antigravity). Une fenêtre ouverte avant setup garde l'ancienne version.
2. **Avec `--hook`, approuve le hook dans Codex :** tape `/hooks`, ouvre `PreToolUse` et approuve « Brighella folder lock ». Codex l'ignore tant que ce n'est pas fait. S'il affiche 0 installé, ce Codex n'a pas été redémarré.
3. **Vérifie :** `npx github:BryanBoisleve/Brighella doctor`. Il dit ce qu'il reste à faire, s'il reste quelque chose.

Les commandes ci-dessous s'écrivent `brighella ...`. Sans installation globale, utilise `npx github:BryanBoisleve/Brighella ...`, ou `node Brighella/bin/brighella.mjs ...` depuis un clone git.

### Mettre à jour

Relance `npx github:BryanBoisleve/Brighella setup --yes` (tes réglages sont gardés), ou `git pull` dans un clone git. Rouvre ensuite les CLI. Avec npx, le chemin du hook change avec la version : Codex redemande donc de l'approuver.

### Options

Seules les CLI trouvées sont configurées, chacune avec les outils des autres. Options :

- `--only claude|codex|gemini`
- `--hook` / `--no-hook`
- `--dry-run`
- `--profile careful|balanced|open` : sans questions
- `--yes` : garde les réglages actuels
- `--wizard` : pose les questions même sans terminal

Mistral est configuré si la CLI `vibe` est trouvée. Il n'est jamais maître, seulement un agent que les autres peuvent appeler, et il reste **désactivé** tant que tu ne l'actives pas.

## Utilisation

Il suffit de demander, dans l'un ou l'autre :

> Demande à Codex de relire la gestion d'erreurs de src/server.ts et de lister les vrais bugs.

> Utilise ask_claude pour écrire les tests de parser.py, avec l'écriture autorisée.

Paramètres (identiques dans les deux sens) : `prompt` et `cwd` obligatoires ; `write` (écriture dans `cwd`, défaut false) ; `web_search` (défaut false) ; `session_id` pour reprendre une session ; `effort`, plafonné par `max_effort` ; `model` (Claude, Gemini, Mistral) ; `subagents` (Codex) ; `timeout_s` ; `background` pour obtenir un `job_id` tout de suite et lire le résultat avec `get_job`.

Nouveaux paramètres :

- `patch` : l'agent modifie une copie jetable, ton dossier n'est jamais touché. Tu reçois le diff et un fichier patch (`git -C <dossier> apply <patch>`).
- `worktree` : dépôts git seulement. L'agent travaille dans son propre worktree, sur la branche `brighella/<job>`, sans verrouiller ton dossier.
- `review_by` : après une écriture qui a changé des fichiers, le diff est relu par cet agent, en lecture seule, et sa relecture est ajoutée à la réponse.
- `fallback` : une liste d'agents. Si l'agent échoue sur un quota ou une limite et n'a rien changé, la même tâche part au suivant.

Outils en plus, dans chaque serveur :

- `ask_all(prompt, cwd, agents?)` : la même question à plusieurs agents en parallèle, en lecture seule, une section par agent.
- `ask_swarm(tasks, max_parallel?)` : plusieurs tâches `{ agent, prompt, cwd, write?, patch?, worktree?, review_by? }`, au plus `max_parallel` à la fois. Le swarm passe en arrière-plan s'il y a plus de tâches que ça.
- `review_job(job_id, reviewer?, focus?)` : un autre agent relit, en lecture seule, ce qu'un job en écriture, patch ou worktree a modifié, et répond KEEP, FIX ou DISCARD avec les problèmes en fichier:ligne. Par défaut, le relecteur n'est pas l'auteur. `review_by` fait la même chose automatiquement, juste après l'écriture.
- `list_jobs` : les jobs en cours et récents de toutes les conversations.
- `get_job(job_id, wait_s?, offset?, cancel?)` : attend un job (simple, ask_all ou swarm), lit la suite d'une longue réponse, ou l'annule, même lancé par une autre conversation.

Suivre et mesurer :

```sh
brighella watch   # page locale (127.0.0.1, jeton aléatoire) : jobs en cours, dernière étape, tâches, réponses, stats, bouton stop
brighella usage   # appels, réussite, délais dépassés, quotas, durée médiane, p90 et totale, tokens et coût, par agent (--days N, --json ; alias : stats)
```

## Ce que l'agent appelé peut faire

- Mistral (Vibe) : **pas de bac à sable système**, les limites ne tiennent que par la CLI Vibe. Aucun shell n'est jamais autorisé. En lecture seule, `write_file` et `edit` sont aussi désactivés ; avec `write=true`, l'écriture est autorisée, et `outside_workdir = "deny"` empêche de sortir du dossier. Le réseau reste ouvert et `deny_paths` n'est pas garanti : Brighella refuse un `cwd` situé dans un dossier interdit. Mistral est désactivé par défaut. À n'activer que pour du code que tu acceptes d'envoyer à Mistral : `brighella config set mistral.enabled true`. Il n'a pas encore été testé avec le vrai service de Mistral.

- Lecture seule par défaut. `write=true` : écriture limitée à `cwd`.
- Codex : profil de permissions (`:read-only` ou `:workspace`), commandes sans réseau, chemins sensibles (`deny_paths`) refusés par le bac à sable (Codex 0.180 ou plus récent). Les autres fichiers hors de `cwd` restent lisibles, sauf avec `strict_read`.
- Claude : Read, Grep et Glob ; Edit et Write en plus avec `write=true`, acceptés dans `cwd` seulement ; pas de shell ; chemins sensibles refusés (`deny_paths`) ; lecture limitée à `cwd` avec `strict_read`.
- Gemini (Antigravity) : lecture seule par défaut (écritures et commandes refusées par des règles explicites) ; avec `write=true`, mode `accept-edits` limité à `cwd`, commandes dans le bac à sable du terminal sans réseau ; chemins sensibles refusés ; aucun serveur MCP.
- Toute demande de permission est refusée automatiquement. Chez Gemini, une telle demande arrête l'exécution : Brighella transforme donc tout ce qu'il refuse en règles explicites, et une écriture hors de `cwd` arrête l'appel sans rien écrire, avec un message qui le dit.

Détails dans [SECURITY.md](SECURITY.md).

## Filets de sécurité

- **Verrou par dossier** : un appel en écriture verrouille son dossier (et ses parents et sous-dossiers) pour toutes les conversations de la machine. Les autres attendent jusqu'à `lock_wait_s`, puis reçoivent « Folder busy ». La lecture seule n'est jamais bloquée.
- **Hook de modification (facultatif, `setup --hook`)** : les modifications du maître sont bloquées pendant qu'un agent écrit dans ce dossier : Claude Code (Edit, Write), Codex (`apply_patch`) et Antigravity (`write_file`, `edit_file`). Codex ignore le hook tant que tu ne l'as pas approuvé (voir [Après setup](#après-setup)). Les commandes de terminal qui écrivent des fichiers ne sont pas couvertes.
- **Modes patch et worktree** : l'agent travaille dans une copie, et tu décides de ce que tu appliques. Les fichiers ignorés par git (`node_modules`, `.env`...) ne sont pas dans un worktree.
- **Relecture croisée** : avec `review_by`, un autre agent relit chaque diff avant que tu le gardes.
- **Sauvegarde** : avant un appel en écriture dans un dépôt git, un instantané est rangé sous `refs/brighella/<job>` sans toucher ton index ni ton arbre de travail. La réponse liste les fichiers ajoutés, modifiés et supprimés, avec la commande `git restore` pour annuler.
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

Une clé sans préfixe vaut pour tous les agents ; `codex.<clé>`, `claude.<clé>`, `gemini.<clé>` et `mistral.<clé>` valent quand cet agent est celui qu'on appelle. Les variables `BRIGHELLA_<CLÉ>` et `BRIGHELLA_<AGENT>_<CLÉ>` passent avant le fichier. Les arguments d'un appel ne peuvent jamais dépasser les plafonds `allow_*` et `max_*`. La liste complète des réglages est dans le [README anglais](README.md#settings).

## Désinstallation

```sh
npx github:BryanBoisleve/Brighella uninstall
```

Retire les enregistrements, les hooks et la copie, et remet comme avant les fichiers modifiés par `setup`. Le fichier de réglages est gardé.

## Développement

```sh
npm test            # faux agents, aucun quota utilisé
npm run test:live   # vrais allers-retours dans les deux sens (un peu de quota)
```

## Licence

MIT. Brighella n'est affilié ni à Anthropic, ni à OpenAI, ni à Google, ni à Mistral AI.
