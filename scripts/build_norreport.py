"""Typical S-train travel time (minutes) from every S-tog station to Nørreport, written into data/s_tog_stations.json.

Built from the line maps: minutes from Nørreport along each line, based on typical timetable running times
(about 2 min per stop in the city, 2-4 min in the suburbs). Ring line F stations don't pass Nørreport,
so they get the quickest route via a transfer station plus TRANSFER minutes.
"""
import json

TRANSFER = 4
LINES = {
    "central": [("Nørreport", 0), ("Vesterport", 2), ("Københavns Hovedbanegård", 4), ("Østerport", 3), ("Nordhavn", 5), ("Svanemøllen", 7)],
    "hillerød": [("Hellerup", 9), ("Bernstorffsvej", 11), ("Gentofte", 13), ("Jægersborg", 15), ("Lyngby", 17), ("Sorgenfri", 20), ("Virum", 22),
                 ("Holte", 25), ("Birkerød", 29), ("Allerød", 34), ("Hillerød", 40)],
    "klampenborg": [("Charlottenlund", 12), ("Ordrup", 14), ("Klampenborg", 16)],
    "farum": [("Ryparken", 9), ("Emdrup", 11), ("Dyssegård", 13), ("Vangede", 14), ("Kildebakke", 16), ("Buddinge", 17), ("Stengården", 19),
              ("Bagsværd", 21), ("Skovbrynet", 22), ("Hareskov", 24), ("Værløse", 27), ("Farum", 31)],
    "west": [("Dybbølsbro", 6), ("Carlsberg", 8), ("Valby", 10)],
    "høje taastrup": [("Danshøj", 12), ("Hvidovre", 14), ("Rødovre", 16), ("Brøndbyøster", 18), ("Glostrup", 21), ("Albertslund", 24),
                      ("Taastrup", 27), ("Høje Taastrup", 29)],
    "frederikssund": [("Langgade", 11), ("Peter Bangs Vej", 12), ("Flintholm", 14), ("Vanløse", 15), ("Jyllingevej", 17), ("Islev", 19),
                      ("Husum", 21), ("Herlev", 23), ("Skovlunde", 25), ("Malmparken", 27), ("Ballerup", 29), ("Måløv", 32), ("Kildedal", 34),
                      ("Veksø", 37), ("Stenløse", 40), ("Egedal", 42), ("Ølstykke", 44), ("Frederikssund", 51)],
    "køge": [("Sydhavn", 8), ("Sjælør", 9), ("København Syd", 11), ("Åmarken", 13), ("Friheden", 15), ("Avedøre", 17), ("Brøndby Strand", 19),
             ("Vallensbæk", 21), ("Ishøj", 23), ("Hundige", 26), ("Greve", 28), ("Karlslunde", 31), ("Solrød Strand", 34), ("Jersie", 37),
             ("Køge Nord", 39), ("Ølby", 41), ("Køge", 44)],
}
# Ring line F, in order, 2 min per stop.
RING = ["Hellerup", "Ryparken", "Bispebjerg", "Nørrebro", "Fuglebakken", "Grøndal", "Flintholm", "KB Hallen", "Ålholm",
        "Vigerslev Allé", "Danshøj", "København Syd"]

def main():
    t = {}
    for line in LINES.values():
        for name, m in line:
            t[name] = min(m, t.get(name, 999))
    for i, name in enumerate(RING):
        best = min(t[hub] + TRANSFER + 2 * abs(i - j) for j, hub in enumerate(RING) if hub in t and hub != name) if name not in t else t[name]
        t[name] = min(t.get(name, 999), best)
    path = "data/s_tog_stations.json"
    d = json.load(open(path))
    missing = []
    for st in d["stations"]:
        if st["name"] in t:
            st["norreport_min"] = t[st["name"]]
        else:
            missing.append(st["name"])
    d["norreport_note"] = "Typical S-train minutes to Nørreport (transfers +4 min); waiting time not included."
    json.dump(d, open(path, "w"), ensure_ascii=False, indent=1)
    print("stations:", len(d["stations"]), "missing:", missing)

main()
