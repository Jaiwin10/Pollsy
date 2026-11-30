// Command rsinit initialises a single-node MongoDB replica set for local
// development. Pollsy uses multi-document transactions (vote + tally event),
// which MongoDB only supports on replica sets. Atlas clusters already are one.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

func main() {
	host := flag.String("host", "127.0.0.1:27017", "mongod host:port")
	flag.Parse()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	c, err := mongo.Connect(options.Client().ApplyURI("mongodb://" + *host + "/?directConnection=true"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	var out bson.M
	err = c.Database("admin").RunCommand(ctx, bson.D{{Key: "replSetInitiate", Value: bson.M{
		"_id": "rs0", "members": bson.A{bson.M{"_id": 0, "host": *host}},
	}}}).Decode(&out)
	if err != nil {
		fmt.Println("replSetInitiate:", err, "(already initialised is fine)")
		return
	}
	fmt.Println("replica set rs0 initialised")
}
