# Brighella

**Tes agents de code IA travaillent enfin en équipe.** Claude Code, Codex et Gemini peuvent se demander un second avis, se partager le travail et relire le code des autres, sans quitter le terminal et avec les abonnements que tu as déjà.

[![CI](https://github.com/BryanBoisleve/Brighella/actions/workflows/ci.yml/badge.svg)](https://github.com/BryanBoisleve/Brighella/actions/workflows/ci.yml) [![Node 20+](https://img.shields.io/badge/node-20%2B-2f7d4f)](package.json) [![No dependencies](https://img.shields.io/badge/dependencies-0-2f7d4f)](package.json) [![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Démarrer](#démarrer) · [Ce que tu peux demander](#ce-que-tu-peux-demander) · [Sécurité](#sécurité) · [Référence](docs/REFERENCE.fr.md) · [English version](README.md)

<a href=".github/assets/brighella.mp4"><img src=".github/assets/video.gif" alt="Brighella en une minute : les agents font la course, débattent, se partagent un travail, se relisent, avec une page et un chat communs" width="100%"></a>

<sub>Clique pour voir la vidéo, avec le son (en anglais, 1 min 15).</sub>

<img src=".github/assets/demo.gif" alt="Un vrai essai : trois agents écrivent la même fonction, se notent entre eux, et le meilleur changement est appliqué en un clic depuis la page de suivi" width="100%">

<sub>Un vrai essai, accéléré pendant que les agents travaillent : trois agents écrivent la même fonction, se notent sans savoir qui a écrit quoi, et le meilleur changement est appliqué en un clic.</sub>

## Pourquoi

Un modèle a ses angles morts, et il les trouve rarement en se relisant lui-même. Tu paies peut-être deux ou trois abonnements IA, pour n'en utiliser qu'un à la fois. Brighella les relie :

- **Un vrai second avis.** Une autre famille de modèles lit le même code et te dit où elle n'est pas d'accord.
- **Plus de travail en même temps.** Confie les tests, la refonte et la chasse aux bugs, chacun à un agent différent.
- **Un travail qui continue.** Quand un agent atteint son quota, la tâche peut passer au suivant.

Tu restes dans ta CLI préférée. C'est elle qui appelle les autres.

## Démarrer

Il te faut [Node.js 20 ou plus](https://nodejs.org) et au moins deux CLI connectées parmi [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex CLI](https://github.com/openai/codex) et [Google Antigravity CLI](https://antigravity.google) (Gemini). macOS, Linux et Windows.

```sh
npx brighella@latest setup --hook
```

Setup pose quelques questions de sécurité, connecte les CLI qu'il trouve, puis te dit ce qu'il te reste à faire : rouvrir tes CLI et approuver un hook dans Codex.

**Ou laisse ton agent l'installer.** Colle ceci dans Claude Code, Codex ou Antigravity :

> Installe Brighella en suivant https://github.com/BryanBoisleve/Brighella/blob/main/docs/INSTALL.md

**Seulement Claude Code ?** Le plugin s'installe en une ligne, sans setup : `/plugin install brighella --marketplace BryanBoisleve/Brighella`. Claude Code peut alors appeler les autres, mais eux ne peuvent pas diriger.

Puis essaie :

> Utilise ask_all pour demander aux autres agents ce qui pourrait casser dans ce projet.

## Ce que tu peux demander

Dis-le simplement. Ton agent choisit le bon outil.

| Tu dis | Ce qui se passe |
|---|---|
| *« Demande à Codex et Gemini si cette migration est sûre. »* | Les deux lisent le code en même temps et répondent côte à côte. |
| *« Fais corriger ce bug par Codex, en patch. »* | Codex travaille sur une copie. Tu reçois un diff à appliquer, et ton dossier n'est pas touché. |
| *« Que Claude écrive les tests, et que Gemini les relise. »* | Claude écrit, Gemini lit le diff et répond KEEP, FIX ou DISCARD. |
| *« Répartis ces trois tâches entre les agents. »* | Elles tournent en parallèle. S'ils sont plusieurs à écrire dans le même dépôt git, chacun a son worktree. |
| *« Fais-les débattre : faut-il renvoyer null ou lever une erreur ? »* | Chacun répond, lit les autres, puis dit ce qu'il garde ou change. |
| *« Fais la course sur ce bug, en patch. »* | Tous partent en même temps. Le premier diff gagne, les autres sont arrêtés. |
| *« Demande à tous, et qu'un jury choisisse la meilleure réponse. »* | Ils notent les réponses des autres sans savoir de qui elles viennent. Tu as les notes et le classement. |
| *« Faites tous des recherches là-dessus sur le web, avec un seul rapport. »* | Ils cherchent chacun de leur côté. Un seul rapport dit où ils sont d'accord, où ils ne le sont pas, et qui a trouvé chaque source. |
| *« En relais : plan, code, puis relecture de cette fonctionnalité. »* | Un agent après l'autre, dans un worktree à part. |
| *« En relais, mais fais-moi approuver le plan. »* | Le relais s'arrête après le plan. Tu le modifies si tu veux, puis les autres continuent. |
| *« Donne cette correction à celui qui s'en sort le mieux. »* | Tes propres résultats passés choisissent l'agent, et la réponse dit pourquoi. |
| *« Que Codex le fasse, et exige que les tests couvrent l'entrée vide. »* | Un autre agent vérifie chaque point. S'il en manque un, Codex recommence, et tu vois ce qui n'est toujours pas rempli. |
| *« Demande à Codex, et passe à Gemini s'il n'a plus de quota. »* | La tâche change d'agent toute seule si rien n'a été modifié, et la réponse le dit. |

## Fonctionnalités

- **N'importe lequel des trois peut diriger.** Claude Code, Codex et Antigravity reçoivent chacun les autres comme outils, et les sessions peuvent être reprises.
- **Avis groupés et tâches parallèles :** `ask_all` pour une question à tout le monde, `ask_swarm` pour plusieurs tâches à la fois.
- **Courses, débats, jurys, recherches et relais :** `ask_team` pour la bonne réponse la plus rapide, pour des agents qui se répondent, pour un classement à l'aveugle, pour un seul rapport tiré de plusieurs recherches web, ou pour enchaîner plan, code et relecture.
- **Résultats vérifiés :** `expect` liste ce qui doit être vrai à la fin, et un autre agent le contrôle.
- **Le meilleur agent pour ton travail :** `brighella bench` redonne tes propres tâches à chaque agent et les compare dans le temps, et `ask_auto` se sert des résultats. Ton propre avis, **Good** ou **Bad**, sur un job compte aussi.
- **Mémoire de projet :** un court texte que chaque agent reçoit sur ce projet, écrit une fois avec `brighella memory`.
- **Recettes :** `pre-release`, `build-and-check`, `second-opinion`, `find-bug`, `research`, ou les tiennes dans un petit fichier JSON.
- **Le bon modèle pour chaque tâche :** `quick`, `standard` ou `deep` fixe le modèle et l'effort, et chaque réponse indique ce qui a servi.
- **Rôles :** `reviewer`, `security`, `tester`, `skeptic` et d'autres, ou les tiens dans un fichier texte.
- **Commandes dans Claude Code :** `/brighella:ask`, `/brighella:review`, `/brighella:debate`, `/brighella:race`, `/brighella:jury`, `/brighella:relay`, `/brighella:auto`, `/brighella:patch`, `/brighella:split`, `/brighella:recipe`, `/brighella:jobs`, `/brighella:watch`.
- **Trois façons de modifier :** dans ton dossier avec une commande d'annulation, en patch, ou sur une branche git à part.
- **Relecture croisée :** à la demande, après chaque modification d'un agent, ou après chaque tour de Claude Code lui-même (`setup --auto-review`).
- **Images :** montre une capture ou une maquette à Codex, Claude, Mistral, Grok ou Copilot.
- **Une page pour tout suivre :** `brighella watch` montre chaque étape, rejoue un job avec un autre agent, applique ou annule un patch d'un clic, et compare les agents sur tes propres tâches, en graphiques ou en tableaux. Elle s'ouvre toute seule une fois, à ton premier appel ; ensuite, `/brighella:watch`. `brighella digest` résume la semaine.
- **Un chat avec chacun d'eux :** l'onglet **Chat** de cette page montre les conversations de chaque CLI. Continue une conversation, commence-en une, ou passes-en une à une autre IA, entière ou résumée. Joins des fichiers, pose une question à plusieurs IA et continue avec la meilleure réponse, cherche dans toutes tes conversations. Quand un quota est vide, la page propose de continuer avec une autre IA. Coche tes serveurs MCP et tes skills : chacune des six peut s'en servir, avec ton accord avant d'agir. Ce que tu y écris se retrouve dans la CLI, et inversement.
- **Tâches planifiées :** une IA fait la même chose aux jours que tu choisis. Si elle propose une modification, elle attend ton oui.
- **Quota ménagé :** un aperçu avant l'envoi, des réponses courtes, un agent de secours, ou un job qui attend le retour du quota.
- **Tes limites :** appels par heure et par jour, effort de réflexion, tâches simultanées, chemins interdits.
- **Léger :** aucune dépendance, aucun serveur à héberger, aucun compte à créer.

## Sécurité

Laisser des agents appeler des agents n'a de sens que s'ils ne peuvent pas tout casser.

- **Lecture seule par défaut.** Un agent ne modifie que si on le lui demande, et seulement dans le dossier donné.
- **Les secrets restent fermés.** Les fichiers `.env` et les clés SSH et cloud sont refusés à tous les agents (Codex : 0.180 ou plus récent ; Gemini : les `.env` du dossier où il travaille).
- **Pas de collision.** Deux agents appelés par Brighella n'écrivent jamais en même temps dans le même dossier, même depuis deux conversations : le second attend.
- **Annulation.** Dans un dépôt git, un instantané est pris avant chaque appel qui modifie ton dossier, et la réponse donne la commande pour revenir en arrière.
- **Pas de boucle.** Un agent appelé ne peut pas en appeler d'autres.

Le code lu par un agent part chez son fournisseur, comme quand tu utilises sa CLI directement. Les garanties et limites exactes de chacun sont dans [SECURITY.md](SECURITY.md) (en anglais).

## Quels agents

| | Dirige | Peut être appelé | |
|---|---|---|---|
| Claude Code | oui | oui | |
| Codex CLI | oui | oui | |
| Google Antigravity (Gemini) | oui | oui | |
| Grok | non | oui | Désactivé par défaut. Bac à sable système. macOS et Linux. |
| GitHub Copilot | non | oui | Désactivé par défaut : ses limites sont appliquées par la CLI Copilot, pas par un bac à sable système. |
| Mistral Vibe | non | oui | Désactivé par défaut : ses limites sont appliquées par la CLI Vibe, pas par un bac à sable système. |

Pour en activer un : `npx brighella@latest config set grok.enabled true` (ou `copilot`, `mistral`).

## Questions

**Est-ce payant ?** Brighella est gratuit et open source. Les appels comptent dans le quota de tes abonnements. Aucune clé d'API n'est nécessaire : chaque CLI utilise ta propre connexion.

**Le chat montre-t-il mes conversations de chatgpt.com, claude.ai ou gemini.google.com ?** Non, seulement celles des outils en ligne de commande de cette machine.

**Est-ce que mon code part quelque part ?** Brighella n'envoie rien lui-même. Il lance les CLI officielles sur ta machine, et chacune parle à son propre fournisseur.

**Et si je change d'avis ?** `npx brighella@latest config security` repose les questions. `npx brighella@latest uninstall` retire tout et remet les fichiers modifiés comme avant.

## Documentation

- [Référence](docs/REFERENCE.fr.md) : installation, paramètres, réglages, mises à jour
- En anglais : [référence complète](docs/REFERENCE.md), [sécurité](SECURITY.md), [guide d'installation pour agents IA](docs/INSTALL.md), [ajouter un agent](docs/ADAPTERS.md), [historique](CHANGELOG.md)

## Contribuer

Les bugs, les idées et les nouveaux agents sont les bienvenus dans les [issues](https://github.com/BryanBoisleve/Brighella/issues). Si Brighella t'est utile, une étoile aide les autres à le trouver.

## Licence

MIT. Brighella n'est affilié ni à Anthropic, ni à OpenAI, ni à Google, ni à xAI, ni à GitHub, ni à Mistral AI.
