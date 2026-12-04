# Counter service

A count that a client moves through the service's API. Counts are whole
numbers, one counter per service.

## Domain

### Counter

A counter holds a **count**. Every event arrives through the API; the
service applies it only when the rules allow.

```quint
pure val maxCount = 10

type Counter = { count: int }
```

### A counter starts at zero and moves one step at a time

The service starts fresh at zero. Increment, decrement and reset each move
the count by one step; nothing else changes it.

```quint
pure val initial: Counter = { count: 0 }

pure def increment(c: Counter): Counter = { count: c.count + 1 }
pure def decrement(c: Counter): Counter = { count: c.count - 1 }
pure def reset(c: Counter): Counter = { count: 0 }
```

### A count stays between zero and its maximum

No accepted event can push the count below zero or above `maxCount`, so a
persisted count can never hold a value the API could not have produced.

```quint
pure def alwaysWithinRange(c: Counter): bool = 0 <= c.count and c.count <= maxCount
```

### Only a counter below its maximum can be incremented, only a positive one decremented, and only a nonzero one reset

The API refuses what the rules refuse: a full counter cannot be incremented,
an empty one cannot be decremented, and resetting a zero is a no-op request.

```quint
pure def canIncrement(c: Counter): bool = c.count < maxCount
pure def canDecrement(c: Counter): bool = c.count > 0
pure def canReset(c: Counter): bool = c.count != 0
```
