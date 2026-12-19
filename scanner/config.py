"""Search criteria. Change these to change what the scanner keeps."""

MUNICIPALITIES = [
    "gentofte", "lyngby-taarbaek", "gladsaxe",          # inner north
    "rudersdal", "furesoe", "hoersholm", "alleroed",    # middle north
    "hvidovre", "roedovre",                             # west
]
# Extra neighbourhoods inside a bigger municipality: (municipality slug, zip codes)
ZIP_AREAS = [
    ("koebenhavn", ["2500", "2720"]),   # Valby, Vanløse
]
ADDRESS_TYPES = ["villa", "terraced house"]
PRICE_MAX = 8_000_000
MIN_LIVING_AREA = 100      # m²
MIN_ROOMS = 4              # Boligsiden counts the living room, so 4 rooms ≈ 3 bedrooms
MAX_STATION_M = 1500       # straight-line distance to nearest S-train station
NOISE_LIMIT_DB = 58        # shown as a default filter on the website
SOLD_LOOKBACK_DAYS = 180   # keep checking the land registry for a sold price this long
EMAIL_SCHOOL_TOP = 25      # morning email = Perfect match: district school in Denmark's top 25 (overall rank) ...

# Workplaces for the bike-to-work estimate (approximate building positions; keep in sync with WORK in web/app.js).
WORKPLACES = [
    ("Cristina", "NNE", 55.7930, 12.4960),
    ("Dominykas", "Novonesis", 55.7905, 12.5190),
]
BIKE_KMH = 16             # straight line x 1.3 for real streets
BIKEABLE_MIN = 30         # up to 30 min is OK (amber) and the Perfect match limit
BIKE_PERFECT_MIN = 15     # up to 15 min is perfect (green); longer than 30 is red
