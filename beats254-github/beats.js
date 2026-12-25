// Producers and their beats. One object per beat, separated by commas.
// Upload each MP3 preview to previews/<id>.mp3 and each cover to covers/<id>.jpg.
// prices are in KSh. Leave out lease or purchase if it is not offered.
// bid:true opens the purchase licence to the highest bidder. The purchase price is the minimum bid.
// producer.pay lists how artists pay the producer, one line per method.
// Example:
// {id:'your-beat',title:'Your Beat Title',producer:{name:'Producer Name',email:'producer@example.com',pay:['M-Pesa Paybill 123456, account 000000 (Producer Name)']},prices:{lease:3000,purchase:32000},bid:true},
const BEATS=[
];
