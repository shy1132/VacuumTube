const ids = [ 'search', 'home', 'shorts', 'subscriptions', 'library', 'music', 'movies_and_tv', 'live', 'gaming', 'news', 'sports', 'podcasts' ]

const browseIds = {
    'home': 'FEtopics',
    'subscriptions': 'FEsubscriptions',
    'library': 'FElibrary',
    'music': 'FEtopics_music',
    'movies_and_tv': 'FEtopics_movies',
    'live': 'FEtopics_live',
    'gaming': 'FEtopics_gaming',
    'news': 'FEtopics_news',
    'sports': 'FEtopics_sports',
    'podcasts': 'FEtopics_podcasts',

    //no browse id, detected differently in guide-tabs module. unfortunately buggy...
    //'search': '',
    //'shorts': ''
}

const byBrowseId = Object.fromEntries(Object.entries(browseIds).map(([ tab, id ]) => [ id, tab ]))

module.exports = { ids, browseIds, byBrowseId }