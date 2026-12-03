# Généalogie de thèse

**👉 Accéder à la page : [karimhx4.github.io/ThesisGenealogy-](https://karimhx4.github.io/ThesisGenealogy-/)**

Page web statique qui construit l'**arbre généalogique académique** d'un docteur ou d'une doctorante : ses directeurs et directrices de thèse (les « parents »), les directeurs de ceux-ci, et ainsi de suite, ainsi que ses propres doctorants.

## Fonctionnalités

- **Recherche par personne** : on tape un nom, on choisit dans les suggestions, l'arbre se construit génération par génération (3 à 20 générations d'ancêtres, 0 à 2 générations de doctorants).
- **Recherche par laboratoire** : on tape le nom ou le sigle d'un laboratoire ; la page rassemble ses thèses, affiche quelques chiffres, un histogramme des soutenances et les **lignées** du laboratoire (qui a dirigé qui), ainsi qu'un graphe complet.
- Fiche détaillée de chaque personne (thèse, discipline, établissement, directeurs, doctorants) avec liens vers theses.fr, IdRef, Wikidata et le Mathematics Genealogy Project.
- Arbre zoomable et déplaçable (souris, molette, pincement sur mobile), vue en liste, export SVG, lien partageable (`#p=<identifiant>` ou `#labo=<ppn>`).
- Pastilles aux couleurs des épitoges universitaires selon la discipline.

## Sources de données

| Source | Usage |
| --- | --- |
| [theses.fr](https://theses.fr) (API de l'Abes) | Source principale : thèses françaises soutenues depuis 1985 et thèses en préparation, personnes et leurs rôles (auteur, directeur…), partenaires de recherche (laboratoires). |
| [Wikidata](https://www.wikidata.org) | Complément pour les générations anciennes (thèses avant 1985) ou étrangères, via la propriété *directeur de thèse* (P184). Rattachement certain par l'identifiant IdRef (P269) ; sinon par nom exact, signalé « à vérifier ». |
| [Sudoc](https://www.sudoc.abes.fr) et [IdRef](https://www.idref.fr) (Abes) | Thèses antérieures à 1985 (thèses d'État, de 3e cycle) : la notice Sudoc donne la thèse et, quand elle le précise, son directeur ; IdRef liste les thèses dirigées par chacun. IdRef sert aussi à retrouver les laboratoires. |
| `data/archives.json` | Liens d'encadrement relevés à la main dans des documents fiables (notices de titres et travaux, hommages publiés par les observatoires), chacun avec sa source. On peut y ajouter des lignes sur le même modèle. |

Toutes les requêtes partent directement du navigateur : il n'y a aucun serveur à faire tourner.

## Mise en ligne

Le site est entièrement statique (`index.html`, `css/`, `js/`). Pour le publier avec GitHub Pages : **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`**. Il sera alors accessible à l'adresse `https://<utilisateur>.github.io/ThesisGenealogy-/`.

En local, servez le dossier avec n'importe quel serveur statique (les modules ES ne se chargent pas en `file://`) :

```sh
python3 -m http.server 8000
# puis http://localhost:8000
```

## Limites

- theses.fr ne recense les thèses qu'à partir de 1985 : au-delà, l'arbre dépend du Sudoc (quand la notice nomme le directeur, ce qui est rare pour les thèses d'État des années 1960), de Wikidata et des archives citées.
- Les homonymes et les fiches personnes non liées à IdRef peuvent couper une lignée ; la fiche de chaque personne permet de relancer la recherche (« Chercher ses directeurs de thèse »).
- Pour un laboratoire, les 3 000 premières thèses sont analysées.

## Structure

```
index.html        page
css/style.css     styles
js/api.js         accès à theses.fr, Wikidata, IdRef
js/genealogy.js   construction du graphe (ancêtres, doctorants, laboratoire)
js/layout.js      placement des nœuds par génération
js/app.js         interface : recherche, rendu SVG, fiches, vue laboratoire
```
