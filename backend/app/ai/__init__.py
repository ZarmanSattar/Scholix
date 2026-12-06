"""Local-only AI helpers.

Everything in this package talks to models running on this computer. The
address is checked on every call, a system proxy is never used, and there
is no cloud fallback: if the local service is not there, the caller is
told so and carries on without it.

Nothing here logs or prints a query, a subquery, paper text, an address
or a key.
"""
