def parse_port(value: str) -> int:
    """Convert a port value."""
    port = int(value)
    if not 1 <= port <= 65535:
        raise ValueError("Port must be between 1 and 65535")
    return port
