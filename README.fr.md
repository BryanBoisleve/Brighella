# Brighella

**Claude Code, Codex CLI et Google Antigravity (Gemini), chacun agent des autres, par MCP.** N'importe lequel peut être le maître et appeler les autres : Claude Code reçoit `ask_codex` et `ask_gemini`, Codex reçoit `ask_claude` et `ask_gemini`, Antigravity reçoit `ask_claude` et `ask_codex`. L'agent appelé travaille vraiment (il lit les fichiers, les modifie si on l'autorise, garde sa session), dans un bac à sable, avec les mêmes règles de sécurité dans tous les sens. Deux des trois CLI suffisent.

[English version](README.md) · **Installation par un agent IA : donne-lui [docs/INSTALL.md](docs/INSTALL.md).**

```
Claude Code ─ask_codex / ask_gemini─▶ Brighella ─▶ codex exec | agy --print
Codex CLI   ─ask_claude / ask_gemini─▶ Brighella ─▶ claude -p  | agy --print
Antigravity ─ask_claude / ask_codex──▶ Brighella ─▶ claude -p  | codex exec
```

Pour demander un second avis, confier une tâche annexe à l'autre agent, ou laisser chaque modèle faire ce qu'il fait le mieux, avec tes abonnements Claude, ChatGPT et Google existants. Pas de clé d'API, aucun coût en plus du quota de tes abonnements.

## Prérequis

- Node.js 20 ou plus récent
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`), connecté
- [Codex CLI](https://github.com/openai/codex) (`codex`), connecté
- [Google Antigravity CLI](https://antigravity.google) (`agy`, modèles Gemini), connecté avec `agy login`
- au moins deux des trois : `setup` ne connecte que les CLI qu'il trouve, chacune avec les outils des autres agents installés (sans Antigravity, Claude Code n'a que `ask_codex` et Codex que `ask_claude`). Une CLI installée plus tard : connecte-toi, et les autres CLI la proposent dès leur prochain démarrage. Relance `setup` seulement pour qu'elle puisse aussi être maître.
- macOS, Linux ou Windows (PowerShell ou cmd ; WSL2 marche aussi). Sous Windows, Claude Code demande Git pour Windows.

Pourquoi Antigravity et pas Gemini CLI : Google remplace Gemini CLI par Antigravity (voir geminicli.com), et Gemini CLI n'accepte plus les comptes Google personnels gratuits ou Google One.

Brighella n'a aucune dépendance.

## Installation

```sh
npx github:BryanBoisleve/Brighella setup     # ajouter --hook pour le verrou des modifications dans Claude Code
npx github:BryanBoisleve/Brighella doctor    # vérifier que tout est en place
```

Une fois le paquet publié sur npm, `npx brighella setup` fera la même chose. Lancé par npx, `setup` copie Brighella dans `~/.local/share/brighella/<version>` (le cache de npx est temporaire) : les clients le lancent ensuite directement, sans téléchargement à chaque démarrage.

`setup` montre ce qu'il modifie et sauvegarde chaque fichier avant (`*.bak-brighella`) :

- Claude Code : un serveur MCP `brighella` (portée utilisateur) qui publie `ask_codex` et `ask_gemini`, et `MCP_TOOL_TIMEOUT` dans `~/.claude/settings.json` pour que les longs appels ne soient pas coupés ;
- Codex : un serveur MCP `brighella` dans `~/.codex/config.toml` qui publie `ask_claude` et `ask_gemini`, avec un délai assorti, et ses outils pré-approuvés (`codex exec` ne peut demander à personne) ;
- Antigravity : un serveur MCP `brighella` dans `~/.gemini/config/mcp_config.json` qui publie `ask_claude` et `ask_codex` (délai de 660 s au lieu de 180), et la règle `mcp(brighella/*)` dans `~/.gemini/antigravity-cli/settings.json` ;
- un fichier de réglages, `~/.config/brighella/config.json`.

Redémarre ensuite les CLI. Seules les CLI trouvées sont configurées, chacune avec les outils des autres. Options : `--only claude|codex|gemini`, `--hook` / `--no-hook`, `--dry-run`.

## Utilisation

Il suffit de demander, dans l'un ou l'autre :

> Demande à Codex de relire la gestion d'erreurs de src/server.ts et de lister les vrais bugs.

> Utilise ask_claude pour écrire les tests de parser.py, avec l'écriture autorisée.

Paramètres (identiques dans les deux sens) : `prompt` et `cwd` obligatoires ; `write` (écriture dans `cwd`, défaut false) ; `web_search` (défaut false) ; `session_id` pour reprendre une session ; `effort`, plafonné par `max_effort` ; `model` (Claude) ; `subagents` (Codex) ; `timeout_s` ; `background` pour obtenir un `job_id` tout de suite et lire le résultat avec `get_job`.

`get_job(job_id, wait_s?, offset?, cancel?)` attend une tâche en arrière-plan, lit la suite d'une longue réponse, ou annule une tâche.

Deux outils de plus :

- `ask_all(prompt, cwd, agents?)` : la même question à plusieurs agents à la fois, en parallèle et en lecture seule, une section par agent. Pour comparer leurs réponses ou chercher un consensus.
- `review_job(job_id, reviewer?, focus?)` : un autre agent relit, en lecture seule, le diff d'un appel en écriture, et répond KEEP, FIX ou DISCARD avec les problèmes ligne par ligne. Par exemple : Codex écrit le code, Claude le relit avant que tu le gardes.

## Ce que l'agent appelé peut faire

- Lecture seule par défaut. `write=true` : écriture limitée à `cwd`.
- Codex : profil de permissions (`:read-only` ou `:workspace`), commandes sans réseau, chemins sensibles (`deny_paths`) refusés par le bac à sable (Codex 0.180 ou plus récent). Les autres fichiers hors de `cwd` restent lisibles.
- Claude : Read, Grep et Glob ; Edit et Write en plus avec `write=true`, acceptés dans `cwd` seulement ; pas de shell ; chemins sensibles refusés (`deny_paths`) ; lecture limitée à `cwd` avec `strict_read`.
- Gemini (Antigravity) : lecture seule par défaut (écritures et commandes refusées par des règles explicites) ; avec `write=true`, mode `accept-edits` limité à `cwd`, commandes dans le bac à sable du terminal sans réseau ; chemins sensibles refusés ; aucun serveur MCP.
- Toute demande de permission est refusée automatiquement. Chez Gemini, une telle demande arrête l'exécution : Brighella transforme donc tout ce qu'il refuse en règles explicites, et une écriture hors de `cwd` arrête l'appel sans rien écrire, avec un message qui le dit.

Détails dans [SECURITY.md](SECURITY.md).

## Filets de sécurité

- **Verrou par dossier** : un appel en écriture verrouille son dossier (et ses parents et sous-dossiers) pour toutes les conversations de la machine. Les autres attendent jusqu'à `lock_wait_s`, puis reçoivent « Folder busy ». La lecture seule n'est jamais bloquée.
- **Hook de modification (facultatif, `setup --hook`)** : les Edit et Write de Claude Code sont bloqués pendant qu'un agent écrit dans ce dossier.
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

Une clé sans préfixe vaut pour tous les agents ; `codex.<clé>`, `claude.<clé>` et `gemini.<clé>` valent quand cet agent est celui qu'on appelle. Les variables `BRIGHELLA_<CLÉ>` et `BRIGHELLA_<AGENT>_<CLÉ>` passent avant le fichier. Les arguments d'un appel ne peuvent jamais dépasser les plafonds `allow_*` et `max_*`. La liste complète des réglages est dans le [README anglais](README.md#settings).

## Désinstallation

```sh
npx github:BryanBoisleve/Brighella uninstall
```

Retire les deux enregistrements et la copie, et remet `settings.json` et `config.toml` comme avant. Le fichier de réglages est gardé.

## Développement

```sh
npm test            # faux agents, aucun quota utilisé
npm run test:live   # vrais allers-retours dans les deux sens (un peu de quota)
```

## Licence

MIT. Brighella n'est affilié ni à Anthropic ni à OpenAI.
