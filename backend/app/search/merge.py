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


def _link_by_identifier(records: list[Record], union: _Union) -> None:
    """Join records that share a DOI, an arXiv id or a source id."""
    by_doi: dict[str, int] = {}
    by_arxiv: dict[str, int] = {}
    by_source_id: dict[tuple[str, str], int] = {}

    for index, record in enumerate(records):
        if record.doi:
            first = by_doi.setdefault(record.doi, index)
            if first != index:
                union.union(index, first)

        if record.arxiv_id:
            first = by_arxiv.setdefault(record.arxiv_id, index)
            if first != index:
                union.union(index, first)

        key = (record.source, record.source_id)
        first = by_source_id.setdefault(key, index)
        if first != index:
            union.union(index, first)


def _group_facts(records: list[Record], union: _Union) -> dict[int, dict]:
    """Per group: every description key it offers, and every DOI it holds.

    A key needs all three of normalised title, year and first author, and
    may come from any member, so a group speaks for all of its records.
    """
    facts: dict[int, dict] = {}
    for index, record in enumerate(records):
        entry = facts.setdefault(
            union.find(index), {"keys": set(), "dois": set()}
        )
        if record.doi:
            entry["dois"].add(record.doi)
        title, author = record.title_key, record.first_author_key
        if title and record.year is not None and author:
            entry["keys"].add((title, record.year, author))
    return facts


def _may_join(left: dict, right: dict) -> bool:
    """Two groups that both carry publisher DOIs must share one."""
    if left["dois"] and right["dois"]:
        return bool(left["dois"] & right["dois"])
    return True


def _join_one_pair(records: list[Record], union: _Union) -> bool:
    """Join the first compatible pair of groups sharing a key."""
    facts = _group_facts(records, union)
    owners: dict[tuple, list[int]] = {}

    # Groups are visited by their earliest record, and each group's keys in
    # sorted order, so the same replies always join in the same sequence.
    for root in sorted(facts):
        entry = facts[root]
        for key in sorted(entry["keys"]):
            holders = owners.setdefault(key, [])
            for other in holders:
                if union.find(other) == union.find(root):
                    continue
                if _may_join(facts[other], entry):
                    union.union(other, root)
                    return True
            holders.append(root)
    return False


def _link_by_description(records: list[Record], union: _Union) -> None:
    """Join whole groups that describe the same paper.

    This runs after identifier matching and considers groups that are
    already joined, because a group inherits every key and DOI its members
    brought with them. That inheritance is what stops a preprint from
    pulling two different publisher DOIs together: once it has joined the
    first, the second no longer shares a DOI with it and is refused.
    """
    # Re-read the groups after each join, since a joined group can go on to
    # match further groups through a key it has just inherited.
    while _join_one_pair(records, union):
        pass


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

    # Everything any source said about the kind and field, in source order.
    kinds: list[str] = []
    field_tags: list[str] = []
    for record in members:
        for value in record.kinds:
            if value not in kinds:
                kinds.append(value)
        for value in record.field_tags:
            if value not in field_tags:
                field_tags.append(value)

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
        kinds=kinds,
        field_tags=field_tags,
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
    _link_by_identifier(records, union)
    _link_by_description(records, union)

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
