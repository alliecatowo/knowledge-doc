def parse_port(value: str) -> int:
    """Parse a TCP port from a decimal integer string.

    Args:
        value: Text accepted by Python's integer conversion.

    Returns:
        The parsed port, between 1 and 65535 inclusive.

    Raises:
        ValueError: If value is not an integer string or the parsed value
            is outside the supported port range.
    """
    port = int(value)
    if not 1 <= port <= 65535:
        raise ValueError("Port must be between 1 and 65535")
    return port
