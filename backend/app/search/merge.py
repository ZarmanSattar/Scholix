"""Joining records from several sources into one list of papers.

Sources are always processed in the same fixed order, so the same replies
always produce the same output.
"""
from app.search.models import SOURCE_ORDER, PaperResult, Record, SourceRef
from app.search.text import title_key

RANK_OFFSET = 60


def _ordered(records_by_source: dict[str, list[Record]]) -> list[Record]:
    ordered: list[Record] = []
    for source in SOURCE_ORDER:
        ordered.extend(records_by_source.get(source) or [])
    return ordered


class _Union:
    """Plain union-find over record positions."""

    def __init__(self, size: int):
        self._parent = list(range(size))

    def find(self, item: int) -> int:
        root = item
        while self._parent[root] != root:
            root = self._parent[root]
        while self._parent[item] != root:
            self._parent[item], item = root, self._parent[item]
        return root

    def union(self, left: int, right: int) -> None:
        left_root, right_root = self.find(left), self.find(right)
        if left_root != right_root:
            self._parent[max(left_root, right_root)] = min(left_root, right_root)


def _link_by_identifier(records: list[Record], union: _Union) -> list[bool]:
    """Join records that share a DOI, an arXiv id or a source id."""
    linked = [False] * len(records)
    by_doi: dict[str, int] = {}
    by_arxiv: dict[str, int] = {}
    by_source_id: dict[tuple[str, str], int] = {}

    for index, record in enumerate(records):
        if record.doi:
            seen = by_doi.get(record.doi)
            if seen is None:
                by_doi[record.doi] = index
            else:
                union.union(index, seen)
                linked[index] = linked[seen] = True

        if record.arxiv_id:
            seen = by_arxiv.get(record.arxiv_id)
            if seen is None:
                by_arxiv[record.arxiv_id] = index
            else:
                union.union(index, seen)
                linked[index] = linked[seen] = True

        key = (record.source, record.source_id)
        seen = by_source_id.get(key)
        if seen is None:
            by_source_id[key] = index
        else:
            union.union(index, seen)
            linked[index] = linked[seen] = True

    return linked


def _link_by_description(
    records: list[Record], union: _Union, linked: list[bool]
) -> None:
    """Join look-alikes that no identifier connected.

    Title, year and first author must all match and be known, and two
    different publisher DOIs rule a match out.
    """
    buckets: dict[tuple, list[int]] = {}
    for index, record in enumerate(records):
        if linked[index]:
            continue
        key, author = record.title_key, record.first_author_key
        if not key or record.year is None or not author:
            continue
        buckets.setdefault((key, record.year, author), []).append(index)

    for members in buckets.values():
        clusters: list[list] = []
        for index in members:
            dois = {records[index].doi} if records[index].doi else set()
            for cluster in clusters:
                if cluster[1] and dois and cluster[1] != dois:
                    continue
                union.union(index, cluster[0])
                cluster[0] = union.find(index)
                cluster[1] = cluster[1] | dois
                break
            else:
                clusters.append([union.find(index), set(dois)])


def _first(members: list[Record], attribute: str):
    for record in members:
        value = getattr(record, attribute)
        if value is not None and value != "" and value != []:
            return value
    return None


def _merge_cluster(members: list[Record], used_ids: set[str]) -> PaperResult:
    doi = _first(members, "doi")
    arxiv_id = _first(members, "arxiv_id")

    citation_count = None
    citation_source = None
    for record in members:
        if record.citation_count is not None:
            citation_count = record.citation_count
            citation_source = record.source
            break

    flags = [r.open_access for r in members if r.open_access is not None]
    if True in flags:
        open_access: bool | None = True
    elif False in flags:
        open_access = False
    else:
        open_access = None

    if doi:
        identifier = f"doi:{doi}"
    elif arxiv_id:
        identifier = f"arxiv:{arxiv_id}"
    else:
        identifier = f"{members[0].source}:{members[0].source_id}"
    unique = identifier
    suffix = 2
    while unique in used_ids:
        unique = f"{identifier}#{suffix}"
        suffix += 1
    used_ids.add(unique)

    fields: list[str] = []
    for record in members:
        for value in record.fields:
            if value not in fields:
                fields.append(value)

    return PaperResult(
        id=unique,
        title=_first(members, "title") or members[0].title,
        authors=_first(members, "authors") or [],
        year=_first(members, "year"),
        venue=_first(members, "venue"),
        type=_first(members, "type"),
        language=_first(members, "language"),
        fields=fields,
        abstract=_first(members, "abstract"),
        doi=doi,
        arxiv_id=arxiv_id,
        citation_count=citation_count,
        citation_source=citation_source,
        open_access=open_access,
        pdf_url=_first(members, "pdf_url"),
        url=_first(members, "url"),
        sources=[
            SourceRef(
                source=record.source,
                source_id=record.source_id,
                url=record.url,
                year=record.year,
                citation_count=record.citation_count,
            )
            for record in members
        ],
    )


def _score(members: list[Record]) -> float:
    best: dict[str, int] = {}
    for record in members:
        current = best.get(record.source)
        if current is None or record.position < current:
            best[record.source] = record.position
    return sum(1.0 / (RANK_OFFSET + position) for position in best.values())


def merge_records(records_by_source: dict[str, list[Record]]) -> list[PaperResult]:
    """Remove duplicates and return the papers in interim ranking order."""
    records = _ordered(records_by_source)
    if not records:
        return []

    union = _Union(len(records))
    linked = _link_by_identifier(records, union)
    _link_by_description(records, union, linked)

    clusters: dict[int, list[Record]] = {}
    for index, record in enumerate(records):
        clusters.setdefault(union.find(index), []).append(record)

    scored = []
    used_ids: set[str] = set()
    # Iterate by the cluster's earliest record so ids are assigned in a
    # stable order.
    for root in sorted(clusters):
        members = clusters[root]
        paper = _merge_cluster(members, used_ids)
        thin = not paper.authors and not paper.abstract
        scored.append((1 if thin else 0, -_score(members), root, paper))

    scored.sort(key=lambda row: (row[0], row[1], row[2]))
    return [row[3] for row in scored]


def interim_title_key(title: str) -> str | None:
    """Exposed for callers that want the same normalisation."""
    return title_key(title)
