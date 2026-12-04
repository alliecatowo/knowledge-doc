def parse_port(value: str) -> int:
    """Parse a TCP port from an integer string."""
    port = int(value)
    if not 0 <= port <= 65535:
        raise ValueError("Port must be between 0 and 65535")
    return port
